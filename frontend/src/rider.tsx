import { LiveMap } from "./liveMap";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, money, short, titleCase, type Order } from "./api";
import { useAuth } from "./auth";
import { Link } from "react-router-dom";
import { NavIcon } from "./navigation";
import { Empty, ErrorText, Metric, OrderList, PageHead, StatusAction, useAction, type ViewProps } from "./components";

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
  cumulative_km?: number;
};
type Route = {
  location: { latitude: number; longitude: number } | null;
  order_count: number;
  method: string;
  route: { stops: Stop[] } | null;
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
    <article className={"offer" + (remaining <= 10 ? " is-urgent" : "")}>
      <div className="offer-top">
        <div><strong>Delivery offer {short(offer.order_id)}</strong><small>{money(offer.total_cents)} order total</small></div>
        <span className="offer-clock">{remaining}s<span className="sr-only"> remaining</span></span>
      </div>
      <progress className="offer-time" value={Math.min(30, remaining)} max={30} aria-hidden="true" />
      <div className="offer-actions">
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
  return <section className="panel capacity">
    <h2>Carrying capacity</h2>
    <ErrorText error={error} />
    {data && <>
      <div className="capacity-slots" aria-hidden="true">{Array.from({ length: data.capacity }, (_, i) =>
        <i key={i} className={i < data.active ? "active" : i < data.active + data.reserved ? "reserved" : ""}/>)}</div>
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
  </section>;
}
const stopLabel = (stop: Stop) => (stop.action === "PICKUP" ? "Pick up " : stop.action === "DROPOFF" ? "Drop off " : titleCase(stop.action) + " ") + short(stop.order_id);
const stopDistance = (stop: Stop) => stop.cumulative_km === undefined ? null : stop.cumulative_km.toFixed(1) + " km along route";
function RouteMap({ route }: { route: Route | undefined }) {
  if (!route?.location) return <div className="map-waiting"><NavIcon name="pickup" size={28}/><p>Your map appears once Tomato confirms a fresh GPS position.</p></div>;
  const stops = route.route?.stops ?? [];
  return <LiveMap options={{ rider: route.location, stops,
    orders: stops.filter(stop => stop.action === "DROPOFF").map(stop => ({ id: stop.order_id, dropoff: stop })) }}
    locationLabel="Your confirmed GPS position and approximate planned stops." />;
}
export function Rider({ section, onBadge }: ViewProps) {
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
  const live = offers.data?.offers ?? [];
  const stops = route.data?.route?.stops ?? [];
  useEffect(() => { onBadge("offers", live.length); }, [live.length, onBadge]);
  useEffect(() => { onBadge("orders", route.data?.order_count ?? 0); }, [route.data?.order_count, onBadge]);
  return (
    <>
      <section className={"rider-status" + (gps.sharing ? " is-online" : "")} id="shift">
        <div>
          <h1>{gps.sharing ? "Location sharing on" : "Ready to ride?"}</h1>
          <p>
            {gps.sharing
              ? gps.last ? "Last position confirmed at " + gps.last.toLocaleTimeString("en-IN") : "Waiting for your first GPS position"
              : "Share your location to receive offers."}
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
      <p className="sr-only" role="status">{live.length ? live.length + (live.length === 1 ? " offer waiting" : " offers waiting") : ""}</p>
      {section === "shift" && <div className="shift">
        <div className="shift-map">
          <RouteMap route={route.data}/>
          <div className="metrics">
            <Metric label="Backend availability" value={route.data ? (route.data.location ? "Online" : "Offline") : "—"}
              detail={gps.sharing ? undefined : "Goes offline 60s after your last position"}/>
            <Metric label="Active orders" value={route.data?.order_count ?? "—"} />
          </div>
        </div>
        <div className="shift-side">
          {live.map(offer => <OfferCard key={offer.offer_id} offer={offer}/>)}
          {stops[0] && <section className="next-stop">
            <small>Next stop</small>
            <strong>{stopLabel(stops[0])}</strong>
            <div><span>{stopDistance(stops[0])}</span><Link className="button-link" to="/rider/orders">Go to delivery</Link></div>
          </section>}
          <ShiftCapacity id={id} />
        </div>
      </div>}
      {section === "offers" && <section className="page-section" id="offers">
        <PageHead title="Incoming offers" subtitle="Each offer stays open for 30 seconds."/>
        <ErrorText error={offers.error} />
        {offers.isPending ? <Empty>Checking offers…</Empty> : live.length ?
          <div className="offer-grid">{live.map((offer) => <OfferCard key={offer.offer_id} offer={offer} />)}</div> :
          <Empty>{gps.sharing ? "No live offers. Stay online to receive orders." : "Go online to receive offers."}</Empty>}
      </section>}
      {section === "route" && <section className="page-section" id="route">
        <PageHead title="Planned route" subtitle="A distance-based plan of your stops, not turn-by-turn navigation."/>
        <ErrorText error={route.error} />
        <div className="route-layout">
          <RouteMap route={route.data}/>
          {stops.length ? (
            <ol className="stops">
              {stops.map((stop, index) => (
                <li key={stop.order_id + stop.action} className={stop.action === "PICKUP" ? "is-pickup" : "is-dropoff"}>
                  <span className="stop-number">{index + 1}</span>
                  <div>
                    <strong>{stopLabel(stop)}</strong>
                    <small>{stop.latitude.toFixed(5)}, {stop.longitude.toFixed(5)}</small>
                  </div>
                  <span className="stop-distance">{stopDistance(stop)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <Empty>No active planned stops.</Empty>
          )}
        </div>
      </section>}
      {section === "orders" && <section className="page-section" id="orders">
        <PageHead title="Deliveries" subtitle="Request confirmation at the door. The customer confirms receipt."/>
        <OrderList
          empty="Accepted deliveries appear here."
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
      </section>}
      <p className="fine-print">
        Keep this page open while you are online. Phones can pause GPS in the background, and you go offline 60 seconds after your last position.
      </p>
    </>
  );
}
