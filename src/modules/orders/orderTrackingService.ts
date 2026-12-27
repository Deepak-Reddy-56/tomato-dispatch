import { env } from "../../config/env.js";
import { pool } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import type { FastifyBaseLogger } from "fastify";
import type { OrderStatus } from "./orderState.js";
import type { UserRole } from "../../plugins/auth.js";
import { Errors } from "../../utils/errors.js";
import { getRoadRoute, type Coordinate } from "./roadRoutingClient.js";
import { trackingChannel } from "./trackingHub.js";
import { planAcceptedRoute, riderRouteOrders } from "../dispatch/riderRouteService.js";
import type { RouteOrder } from "../dispatch/routePlanner.js";

const RIDER_LOCATIONS_KEY = "riders:locations";
const RIDER_ONLINE_PREFIX = "riders:online:";

type TrackingOrderRow = {
  id: string;
  customer_id: string;
  status: OrderStatus;
  payment_status: "PENDING" | "SUCCEEDED" | "FAILED";
  status_changed_at: Date;
  assigned_rider_id: string | null;
  delivery_latitude: number | null;
  delivery_longitude: number | null;
  pickup_latitude: number | null;
  pickup_longitude: number | null;
  delivery_request: { request_id: string; expires_at: string } | null;
};

export type TrackingSnapshot = {
  order_id: string;
  assigned_rider_id: string | null;
  status: OrderStatus;
  payment_status: "PENDING" | "SUCCEEDED" | "FAILED";
  status_changed_at: string;
  rider_location: { latitude: number; longitude: number } | null;
  eta_minutes: number | null;
  eta_status:
    | "estimated"
    | "approximate"
    | "not_in_delivery_stage"
    | "unassigned"
    | "missing_delivery_location"
    | "missing_pickup_location"
    | "stale_rider_location"
    | "routing_not_configured"
    | "no_route"
    | "routing_unavailable";
  eta_breakdown: {
    rider_to_pickup_seconds: number | null;
    pickup_handoff_seconds: number | null;
    pickup_to_customer_seconds: number;
  } | null;
  observed_at: string;
  pickup_location?: Coordinate | null;
  delivery_location?: Coordinate | null;
  delivery_request?: { request_id: string; expires_at: string } | null;
};

async function findTrackingOrder(
  orderId: string,
  actor: { sub: string; role: UserRole },
): Promise<TrackingOrderRow> {
  const result = await pool.query<TrackingOrderRow>(
    `SELECT orders.id,
            orders.customer_id,
            orders.status,
            orders.payment_status,
            orders.status_changed_at,
            orders.assigned_rider_id,
            orders.delivery_latitude,
            orders.delivery_longitude,
            restaurant_locations.latitude AS pickup_latitude,
            restaurant_locations.longitude AS pickup_longitude,
            CASE WHEN h.request_id IS NOT NULL
              THEN json_build_object('request_id',h.request_id,'expires_at',h.expires_at)
              ELSE NULL END AS delivery_request
     FROM orders
     LEFT JOIN restaurant_locations
       ON restaurant_locations.restaurant_id = orders.restaurant_id
     LEFT JOIN delivery_handoffs h ON h.order_id=orders.id
       AND orders.status='PICKED_UP' AND h.confirmed_at IS NULL
       AND h.expires_at>statement_timestamp()
     WHERE orders.id = $1`,
    [orderId],
  );
  const order = result.rows[0];
  if (!order) {
    throw Errors.notFound("Order");
  }
  if (actor.role !== "admin" && (actor.role !== "customer" || actor.sub !== order.customer_id)) {
    throw Errors.forbidden("You cannot track this order");
  }
  return order;
}

// A conservative fallback (25 km/h, 1.3x straight-line distance for road
// detours). This is explicitly approximate; it does not claim live traffic.
export function approximateTravelSeconds(from: Coordinate, to: Coordinate): number {
  const rad = (degrees: number) => degrees * Math.PI / 180;
  const dLat = rad(to.latitude - from.latitude);
  const dLng = rad(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLng / 2) ** 2;
  const km = 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
  return Math.round(km * 1.3 / 25 * 3600);
}

async function calculateEta(
  order: TrackingOrderRow,
  riderLocation: TrackingSnapshot["rider_location"],
): Promise<{
  etaMinutes: number | null;
  status: TrackingSnapshot["eta_status"];
  breakdown: TrackingSnapshot["eta_breakdown"];
}> {
  const unavailable = (
    status: Exclude<TrackingSnapshot["eta_status"], "estimated">,
  ) => ({ etaMinutes: null, status, breakdown: null });

  if (order.status !== "READY" && order.status !== "PICKED_UP") {
    return unavailable("not_in_delivery_stage");
  }
  if (!order.assigned_rider_id) {
    return unavailable("unassigned");
  }
  if (
    order.delivery_latitude === null ||
    order.delivery_longitude === null
  ) {
    return unavailable("missing_delivery_location");
  }
  if (!riderLocation) {
    return unavailable("stale_rider_location");
  }

  // A multi-order accepted route must include any intervening stop in ETA.
  // The route is an explicitly approximate geographic plan.
  if (env.ENABLE_ROUTE_BATCHING) {
    const orders = await riderRouteOrders(order.assigned_rider_id);
    if (orders.length >= 2 && orders.every(o => o !== null)) {
      const plan = planAcceptedRoute(riderLocation, orders as RouteOrder[]);
      const dropoff = plan.stops.find(s => s.order_id === order.id && s.action === "DROPOFF");
      const pickup = plan.stops.find(s => s.order_id === order.id && s.action === "PICKUP");
      if (dropoff) {
        const toSeconds = (km: number) => Math.round(km * 1.3 / 25 * 3600);
        const pickupSeconds = pickup ? toSeconds(pickup.cumulative_km) : null;
        const totalSeconds = toSeconds(dropoff.cumulative_km);
        return { etaMinutes: Math.ceil(totalSeconds / 60), status: "approximate",
          breakdown: { rider_to_pickup_seconds: pickupSeconds, pickup_handoff_seconds: null,
            pickup_to_customer_seconds: totalSeconds - (pickupSeconds ?? 0) } };
      }
    }
  }

  const destination = { latitude: order.delivery_latitude, longitude: order.delivery_longitude };
  const pickup = order.status === "READY"
    ? { latitude: order.pickup_latitude, longitude: order.pickup_longitude }
    : null;
  if (pickup && (pickup.latitude === null || pickup.longitude === null)) {
    return unavailable("missing_pickup_location");
  }
  const pickupPoint = pickup as Coordinate | null;
  const legs: Array<[Coordinate, Coordinate]> = pickupPoint
    ? [[riderLocation, pickupPoint], [pickupPoint, destination]]
    : [[riderLocation, destination]];

  let seconds: number[] | null = null;
  if (env.ROUTING_BASE_URL) {
    try {
      const routes = await Promise.all(legs.map(([from, to]) => getRoadRoute(from, to)));
      if (routes.every(route => route !== null)) seconds = routes.map(route => route!.durationSeconds);
    } catch {
      // Use a transparent distance-based estimate when the router is unavailable.
    }
  }
  const status = seconds ? "estimated" : "approximate";
  seconds ??= legs.map(([from, to]) => approximateTravelSeconds(from, to));
  const totalSeconds = seconds.reduce((sum, leg) => sum + leg, 0);
  return {
    etaMinutes: Math.ceil(totalSeconds / 60),
    status,
    breakdown: {
      rider_to_pickup_seconds: pickupPoint ? seconds[0] : null,
      pickup_handoff_seconds: null,
      pickup_to_customer_seconds: seconds[seconds.length - 1],
    },
  };
}

export async function getTrackingSnapshot(
  orderId: string,
  actor: { sub: string; role: UserRole; sid?: string },
  logger?: FastifyBaseLogger,
): Promise<TrackingSnapshot> {
  const order = await findTrackingOrder(orderId, actor);
  let riderLocation: TrackingSnapshot["rider_location"] = null;

  if ((order.status === "READY" || order.status === "PICKED_UP") && order.assigned_rider_id) {
    try {
      if ((await redisClient.exists(`${RIDER_ONLINE_PREFIX}${order.assigned_rider_id}`)) === 1) {
        const [position] = await redisClient.geoPos(RIDER_LOCATIONS_KEY, order.assigned_rider_id);
        if (position) {
          riderLocation = {
            latitude: Number(position.latitude),
            longitude: Number(position.longitude),
          };
        }
      }
    } catch (error) {
      // A missing location must never conceal the authoritative order state
      // or invent a rider position/ETA during a Redis outage.
      logger?.warn({ orderId, errorName: error instanceof Error ? error.name : "Unknown" },
        "Rider location unavailable");
    }
  }

  let eta: Awaited<ReturnType<typeof calculateEta>>;
  try {
    eta = await calculateEta(order, riderLocation);
  } catch (error) {
    logger?.error(
      { orderId, errorName: error instanceof Error ? error.name : "Unknown" },
      "Road-route ETA calculation failed",
    );
    eta = {
      etaMinutes: null,
      status: "routing_unavailable",
      breakdown: null,
    };
  }

  return {
    order_id: order.id,
    assigned_rider_id: ["READY", "PICKED_UP"].includes(order.status) ? order.assigned_rider_id : null,
    status: order.status,
    payment_status: order.payment_status,
    status_changed_at: order.status_changed_at.toISOString(),
    rider_location: riderLocation,
    eta_minutes: eta.etaMinutes,
    eta_status: eta.status,
    eta_breakdown: eta.breakdown,
    observed_at: new Date().toISOString(),
    ...(actor.role === "customer" && actor.sid ? {
      delivery_request: order.delivery_request,
      pickup_location: order.pickup_latitude !== null && order.pickup_longitude !== null
        ? { latitude: order.pickup_latitude, longitude: order.pickup_longitude } : null,
      delivery_location: order.delivery_latitude !== null && order.delivery_longitude !== null
        ? { latitude: order.delivery_latitude, longitude: order.delivery_longitude } : null,
    } : {}),
  };
}

export async function publishOrderTrackingUpdate(
  orderId: string,
  type: "status" | "assignment" | "location",
): Promise<void> {
  // A notification failure must not turn an already committed mutation into
  // an HTTP 500. Open streams periodically reconcile against the source of truth.
  try {
    await redisClient.publish(trackingChannel(orderId), JSON.stringify({ type, order_id: orderId }));
  } catch (error) {
    console.error("Tracking notification failed", { orderId, type, error: error instanceof Error ? error.name : "unknown" });
  }
}
