import { LiveMap } from "./liveMap";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, money, short, titleCase, type Order } from "./api";
import { useAuth } from "./auth";
import {
  Empty,
  ErrorText,
  Metric,
  OrderList,
  Panel,
  StatusAction,
  useAction,
} from "./components";

type Offer = {
  offer_id: string;
  order_id: string;
  restaurant_id: string;
  total_cents: number;
  expires_at: string;
};
type Stop = {
  order_id: string;
  action: string;
  latitude: number;
  longitude: number;
  distance_from_previous_km?: number;
};
type Route = {
  location: { latitude: number; longitude: number } | null;
  order_count: number;
  method: string;
  route: { stops: Stop[]; total_distance_km: number } | null;
};
function useLocationSharing(id: string) {
  const { api } = useAuth();
  const [sharing, setSharing] = useState(false),
    [last, setLast] = useState<Date | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!sharing) return;
    if (!navigator.geolocation) {
      setError("This browser has no GPS access.");
      setSharing(false);
      return;
    }
    let active = true, inFlight = false;
    async function ping() {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        // Request a new fix even while stationary; watchPosition may not emit
        // new samples while waiting for the customer at their doorstep.
        const position = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true, maximumAge: 5000, timeout: 10000,
          }));
        if (!active) return;
        const age = Math.max(0, Math.round(Date.now() - position.timestamp));
        if (age >= 20000) throw new Error("GPS location is stale. Waiting for a fresh location.");
        await api("/api/riders/" + id + "/location", json({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy_m: position.coords.accuracy,
          fix_age_ms: age,
        }));
        if (active) {
          setLast(new Date());
          setError("");
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Unable to get a fresh GPS location.");
      } finally {
        inFlight = false;
      }
    }
    void ping();
    const interval = setInterval(() => void ping(), 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [sharing, id, api]);
  return { sharing, setSharing, last, error };
}
function RequestDelivery({ order, sharing }: { order: Order; sharing: boolean }) {
  const { api } = useAuth();
  const action = useAction(() =>
    api("/api/orders/" + order.id + "/delivery-request", json({})),
    [["orders"], ["route"]],
  );
  if (order.delivery_request) return <div>
    <span className="badge amber">Awaiting customer confirmation</span>
    <small>Keep GPS on until receipt is confirmed.</small>
  </div>;
  return <div>
    <button disabled={!sharing || action.isPending} onClick={() => action.mutate(undefined)}>
      {action.isPending ? "Requesting…" : "Request delivery confirmation"}
    </button>
    {sharing ? <small>Available within 250 m of the delivery point.</small> : <small>Enable location sharing to request confirmation.</small>}
    <ErrorText error={action.error} />
  </div>;
}

function OfferCard({ offer }: { offer: Offer }) {
  const { api, account } = useAuth();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = Math.max(
    0,
    Math.ceil((new Date(offer.expires_at).getTime() - now) / 1000),
  );
  const respond = useAction(
    (verb: string) =>
      api(
        "/api/riders/" + account!.id + "/offers/" + offer.offer_id + "/" + verb,
        json({}),
      ),
    [["offers"], ["route"], ["orders"]],
  );
  return (
    <article className="offer">
      <div>
        <b>Delivery offer {short(offer.order_id)}</b>
        <small>
          {money(offer.total_cents)} order total · {remaining}s remaining
        </small>
      </div>
      <div className="buttons">
        <button
          disabled={!remaining || respond.isPending}
          onClick={() => respond.mutate("accept")}
        >
          Accept
        </button>
        <button
          className="secondary"
          disabled={!remaining || respond.isPending}
          onClick={() => respond.mutate("decline")}
        >
          Decline
        </button>
      </div>
      <ErrorText error={respond.error} />
    </article>
  );
}
type Capacity = { capacity: number; active: number; reserved: number; available: number };
function ShiftCapacity({ id }: { id: string }) {
  const { api } = useAuth();
  const { data, error } = useQuery({
    queryKey: ["capacity", id],
    queryFn: () => api<Capacity>("/api/riders/" + id + "/capacity"),
    refetchInterval: 5000,
  });
  const [choice, setChoice] = useState<number | null>(null);
  const update = useAction((capacity: number) =>
    api<Capacity>("/api/riders/" + id + "/capacity", json({ capacity }, "PATCH")),
    [["capacity", id], ["route"], ["offers"]]);
  const chosen = choice ?? data?.capacity ?? 2;
  return <Panel title="Carrying capacity" subtitle="Set the number of orders you can safely carry this shift. You can change it at any time.">
    <ErrorText error={error} />
    {data && <>
      <div className="metrics">
        <Metric label="Current limit" value={data.capacity} />
        <Metric label="Assigned / reserved" value={data.active + " / " + data.reserved} />
        <Metric label="Available slots" value={data.available} />
      </div>
      <form className="capacity-form" onSubmit={event => { event.preventDefault(); update.mutate(chosen); }}>
        <label htmlFor="shift-capacity">Orders you can carry</label>
        <select id="shift-capacity" value={chosen} onChange={event => setChoice(Number(event.target.value))}>
          {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n} disabled={n < data.active + data.reserved}>{n}</option>)}
        </select>
        <button disabled={update.isPending || chosen === data.capacity || chosen < data.active + data.reserved}>Save capacity</button>
      </form>
      <ErrorText error={update.error} />
    </>}
  </Panel>;
}
export function Rider({ section }: { section: string }) {
  const { api, account } = useAuth();
  const id = account!.id;
  const gps = useLocationSharing(id);
  const offers = useQuery({
    queryKey: ["offers", id],
    queryFn: () => api<{ offers: Offer[] }>("/api/riders/" + id + "/offers"),
    refetchInterval: 2000,
  });
  const route = useQuery({
    queryKey: ["route", id],
    queryFn: () => api<Route>("/api/riders/" + id + "/route"),
    refetchInterval: 5000,
  });
  return (
    <>
      <section className="rider-hero" id="shift">
        <div>
          <h1>{gps.sharing ? "Location sharing on" : "Ready to ride?"}</h1>
          <p>
            {gps.sharing
              ? "Your browser shares fresh GPS coordinates every five seconds."
              : "Enable GPS to become available for dispatch."}
          </p>
        </div>
        <button
          className={gps.sharing ? "secondary" : "primary"}
          onClick={() => gps.setSharing(!gps.sharing)}
        >
          {gps.sharing ? "Stop sharing" : "Go online"}
        </button>
      </section>
      <ErrorText error={gps.error} />
      {section === "shift" && <div className="metrics">
        <Metric
          label="Backend availability"
          value={
            route.data ? (route.data.location ? "Online" : "Offline") : "—"
          }
          detail={
            !gps.sharing ? "Last ping expires after 60s" : "Fresh GPS required"
          }
        />
        <Metric label="Active orders" value={route.data?.order_count ?? "—"} />
        <Metric
          label="Last confirmed ping"
          value={gps.last ? gps.last.toLocaleTimeString() : "—"}
        />
      </div>}
      {section === "shift" && <ShiftCapacity id={id} />}
      {section === "offers" && <Panel
          title="Incoming offers" id="offers"
          subtitle="Accept before the server-side 30-second timeout"
        >
          <ErrorText error={offers.error} />
          {offers.isPending ? (
            <Empty>Checking offers…</Empty>
          ) : offers.data?.offers.length ? (
            offers.data.offers.map((offer) => (
              <OfferCard key={offer.offer_id} offer={offer} />
            ))
          ) : (
            <Empty>No live offers. Stay online to receive orders.</Empty>
          )}
        </Panel>}
        {section === "route" && <Panel
          title="Planned route" id="route"
          subtitle="Geographic route estimate from dispatch, not road navigation"
        >
          <ErrorText error={route.error} />
          {route.data?.location && <LiveMap options={{ rider: route.data.location, stops: route.data.route?.stops ?? [],
            orders: (route.data.route?.stops ?? []).filter(stop => stop.action === "DROPOFF").map(stop => ({ id: stop.order_id, dropoff: stop })) }}
            locationLabel="Your confirmed GPS position and approximate planned stops." />}

          {route.data?.route?.stops.length ? (
            <ol className="stops">
              {route.data.route.stops.map((stop, index) => (
                <li key={stop.order_id + stop.action}>
                  <span className="stop-number">{index + 1}</span>
                  <div>
                    <b>
                      {titleCase(stop.action)} {short(stop.order_id)}
                    </b>
                    <small>
                      {stop.latitude.toFixed(5)}, {stop.longitude.toFixed(5)}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <Empty>No active planned stops.</Empty>
          )}
        </Panel>}
      {section === "orders" && <Panel
        title="Assigned deliveries" id="orders"
        subtitle="Request confirmation at the doorstep; the customer confirms receipt."
      >
        <OrderList
          action={(order) => (
            <>
              {order.status === "READY" && (
                <StatusAction
                  order={order}
                  status="PICKED_UP"
                  label="Confirm pickup"
                />
              )}
              {order.status === "PICKED_UP" && (
                <RequestDelivery order={order} sharing={gps.sharing} />
              )}
            </>
          )}
        />
      </Panel>}
      <p className="muted small">
        Keep this page open while available. Background mobile browsers may
        suspend GPS and requests. Stopping sharing or closing the page lets the
        backend mark the rider offline after its existing 60-second timeout.
      </p>
    </>
  );
}
