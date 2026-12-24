import { env } from "../../config/env.js";
import { pool } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import type { FastifyBaseLogger } from "fastify";
import type { UserRole } from "../../plugins/auth.js";
import { Errors } from "../../utils/errors.js";
import { getRoadRoute } from "./roadRoutingClient.js";

const RIDER_LOCATIONS_KEY = "riders:locations";
const RIDER_ONLINE_PREFIX = "riders:online:";

type TrackingOrderRow = {
  id: string;
  customer_id: string;
  status: string;
  assigned_rider_id: string | null;
  delivery_latitude: number | null;
  delivery_longitude: number | null;
  pickup_latitude: number | null;
  pickup_longitude: number | null;
};

export type TrackingSnapshot = {
  order_id: string;
  status: string;
  rider_location: { latitude: number; longitude: number } | null;
  eta_minutes: number | null;
  eta_status:
    | "estimated"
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
};

export function trackingChannel(orderId: string): string {
  return `orders:${orderId}:tracking`;
}

async function findTrackingOrder(
  orderId: string,
  actor: { sub: string; role: UserRole },
): Promise<TrackingOrderRow> {
  const result = await pool.query<TrackingOrderRow>(
    `SELECT orders.id,
            orders.customer_id,
            orders.status,
            orders.assigned_rider_id,
            orders.delivery_latitude,
            orders.delivery_longitude,
            restaurant_locations.latitude AS pickup_latitude,
            restaurant_locations.longitude AS pickup_longitude
     FROM orders
     LEFT JOIN restaurant_locations
       ON restaurant_locations.restaurant_id = orders.restaurant_id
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
  if (!env.ROUTING_BASE_URL) {
    return unavailable("routing_not_configured");
  }

  let riderToPickupSeconds: number | null = null;
  let pickupToCustomerSeconds: number;
  if (order.status === "READY") {
    if (order.pickup_latitude === null || order.pickup_longitude === null) {
      return unavailable("missing_pickup_location");
    }
    const pickupLocation = {
      latitude: order.pickup_latitude,
      longitude: order.pickup_longitude,
    };
    const firstMile = await getRoadRoute(riderLocation, pickupLocation);
    const lastMile = await getRoadRoute(pickupLocation, {
      latitude: order.delivery_latitude,
      longitude: order.delivery_longitude,
    });
    if (!firstMile || !lastMile) {
      return unavailable("no_route");
    }
    riderToPickupSeconds = firstMile.durationSeconds;
    pickupToCustomerSeconds = lastMile.durationSeconds;
  } else {
    const lastMile = await getRoadRoute(riderLocation, {
      latitude: order.delivery_latitude,
      longitude: order.delivery_longitude,
    });
    if (!lastMile) {
      return unavailable("no_route");
    }
    pickupToCustomerSeconds = lastMile.durationSeconds;
  }

  const totalSeconds =
    (riderToPickupSeconds ?? 0) + pickupToCustomerSeconds;
  return {
    etaMinutes: Math.ceil(totalSeconds / 60),
    status: "estimated",
    breakdown: {
      rider_to_pickup_seconds: riderToPickupSeconds,
      pickup_handoff_seconds: null,
      pickup_to_customer_seconds: pickupToCustomerSeconds,
    },
  };
}

export async function getTrackingSnapshot(
  orderId: string,
  actor: { sub: string; role: UserRole },
  logger?: FastifyBaseLogger,
): Promise<TrackingSnapshot> {
  const order = await findTrackingOrder(orderId, actor);
  let riderLocation: TrackingSnapshot["rider_location"] = null;

  if (
    order.assigned_rider_id &&
    (await redisClient.exists(
      `${RIDER_ONLINE_PREFIX}${order.assigned_rider_id}`,
    )) === 1
  ) {
    const [position] = await redisClient.geoPos(
      RIDER_LOCATIONS_KEY,
      order.assigned_rider_id,
    );
    if (position) {
      riderLocation = {
        latitude: Number(position.latitude),
        longitude: Number(position.longitude),
      };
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
    status: order.status,
    rider_location: riderLocation,
    eta_minutes: eta.etaMinutes,
    eta_status: eta.status,
    eta_breakdown: eta.breakdown,
    observed_at: new Date().toISOString(),
  };
}

export async function publishOrderTrackingUpdate(
  orderId: string,
  type: "status" | "assignment" | "location",
): Promise<void> {
  await redisClient.publish(
    trackingChannel(orderId),
    JSON.stringify({ type, order_id: orderId }),
  );
}

export async function publishRiderTrackingUpdates(
  riderId: string,
): Promise<void> {
  const result = await pool.query<{ id: string }>(
    `SELECT id
     FROM orders
     WHERE assigned_rider_id = $1
       AND status IN ('READY', 'PICKED_UP')`,
    [riderId],
  );

  await Promise.all(
    result.rows.map(({ id }) =>
      publishOrderTrackingUpdate(id, "location"),
    ),
  );
}
