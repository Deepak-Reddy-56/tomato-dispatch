import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, money, short, titleCase } from "./api";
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
  const [point, setPoint] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const latest = useRef<GeolocationPosition | null>(null);
  useEffect(() => {
    if (!sharing) return;
    if (!navigator.geolocation) {
      setError("This browser has no GPS access.");
      setSharing(false);
      return;
    }
    let active = true,
      inFlight = false,
      lastSent = 0;
    latest.current = null;
    async function ping() {
      if (
        !active ||
        inFlight ||
        !latest.current ||
        Date.now() - lastSent < 4900
      )
        return;
      if (Date.now() - latest.current.timestamp > 60000) {
        setError("GPS location is stale; not sending old coordinates.");
        return;
      }
      inFlight = true;
      lastSent = Date.now();
      const coords = {
        latitude: latest.current.coords.latitude,
        longitude: latest.current.coords.longitude,
      };
      try {
        await api("/api/riders/" + id + "/location", json(coords));
        if (active) {
          setLast(new Date());
          setPoint(coords);
          setError("");
        }
      } catch (err) {
        if (active)
          setError(err instanceof Error ? err.message : "Location ping failed");
      } finally {
        inFlight = false;
      }
    }
    const watch = navigator.geolocation.watchPosition(
      (position) => {
        latest.current = position;
        if (!lastSent) void ping();
      },
      (err) => {
        if (active) {
          setError(err.message);
          setSharing(false);
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
    const interval = setInterval(() => void ping(), 5000);
    return () => {
      active = false;
      clearInterval(interval);
      navigator.geolocation.clearWatch(watch);
      latest.current = null;
    };
  }, [sharing, id, api]);
  return { sharing, setSharing, last, error, point };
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
export function Rider() {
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
      <section className="rider-hero">
        <div>
          <p className="eyebrow">YOUR DELIVERY SHIFT</p>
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
      <div className="metrics">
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
      </div>
      <div className="split">
        <Panel
          title="Incoming offers"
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
        </Panel>
        <Panel
          title="Planned route"
          subtitle="Geographic route estimate from dispatch, not road navigation"
        >
          <ErrorText error={route.error} />
          {route.data?.location && (
            <p className="callout">
              Latest coordinates: {route.data.location.latitude.toFixed(5)},{" "}
              {route.data.location.longitude.toFixed(5)}
            </p>
          )}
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
        </Panel>
      </div>
      <Panel
        title="Assigned deliveries"
        subtitle="Only assigned orders can be picked up or delivered"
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
                <StatusAction
                  order={order}
                  status="DELIVERED"
                  label="Confirm delivery"
                />
              )}
            </>
          )}
        />
      </Panel>
      <p className="muted small">
        Keep this page open while available. Background mobile browsers may
        suspend GPS and requests. Stopping sharing or closing the page lets the
        backend mark the rider offline after its existing 60-second timeout.
      </p>
    </>
  );
}
