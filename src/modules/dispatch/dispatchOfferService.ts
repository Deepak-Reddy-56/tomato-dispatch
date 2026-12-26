import { env } from "../../config/env.js";
import { pool, withTransaction } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import { Errors } from "../../utils/errors.js";
import type { PoolClient } from "pg";
import { publishOrderTrackingUpdate } from "../orders/orderTrackingService.js";

import { compatibleBatch, type RouteOrder } from "./routePlanner.js";
import { riderRouteOrders, riderPosition } from "./riderRouteService.js";
import { sampleSurge } from "./surgeService.js";
import { orderZone, prioritizeDueOrders, surgeRadius, type DueOrder } from "./surgePolicy.js";

const RIDER_LOCATIONS_KEY = "riders:locations";
const OFFER_TTL_SECONDS = 30;
const RETRY_DELAY_SECONDS = 2;
const REOFFER_COOLDOWN_SECONDS = 60;
const RADIUS_STEPS_KM = [2, 5, 10, 20] as const;
const BATCH_SIZE = 50;
const WORKER_CONCURRENCY = 4;

type DispatchOrder = {
  latitude: number | null;
  longitude: number | null;
  delivery_latitude: number | null;
  delivery_longitude: number | null;
  search_radius_km: string;
  due: boolean;
};

type OfferResult = {
  id: string;
  order_id: string;
  rider_id: string;
  expires_at: Date;
};

function nextRadius(currentRadius: number): number {
  return RADIUS_STEPS_KM.find((radius) => radius > currentRadius) ?? 20;
}

// Every dispatch mutation first locks its order. Only then may it lock a rider,
// offer or outbox row. This serializes expiration, acceptance and cancellation
// for one order; a rider row serializes capacity reservations across orders.
async function lockOrder(client: PoolClient, orderId: string, skipLocked = false) {
  const result = await client.query<{ status: string; assigned_rider_id: string | null; delivery_confirmation_required: boolean }>(
    `SELECT status, assigned_rider_id, delivery_confirmation_required FROM orders WHERE id = $1
     FOR UPDATE ${skipLocked ? "SKIP LOCKED" : ""}`,
    [orderId],
  );
  return result.rows[0];
}

async function lockRider(client: PoolClient, riderId: string, skipLocked = false) {
  const result = await client.query<{ capacity: number; application_rider: boolean }>(
    `SELECT r.capacity, EXISTS (SELECT 1 FROM account_credentials c WHERE c.actor_id=r.actor_id) AS application_rider
     FROM riders r WHERE r.actor_id = $1
     FOR UPDATE ${skipLocked ? "SKIP LOCKED" : ""}`,
    [riderId],
  );
  return result.rows[0];
}

async function riderLoad(client: PoolClient, riderId: string) {
  const result = await client.query<{ active: number; reserved: number }>(
    `SELECT
       (SELECT count(*)::int FROM orders WHERE assigned_rider_id = $1
         AND status IN ('READY', 'PICKED_UP')) AS active,
       (SELECT count(*)::int FROM dispatch_offers WHERE rider_id = $1
         AND status = 'PENDING' AND expires_at > clock_timestamp()) AS reserved`,
    [riderId],
  );
  return result.rows[0];
}

// A cheap prefilter avoids taking locks on obviously full riders. Availability
// is only authoritative after locking the chosen rider and counting again.
async function findEligibleRiders(
  client: PoolClient,
  orderId: string,
  riderIds: string[],
  applicationOrder: boolean,
): Promise<Set<string>> {
  if (!riderIds.length) return new Set();
  const online = await redisClient.mGet(riderIds.map((id) => `riders:online:${id}`));
  const onlineIds = riderIds.filter((_, index) => online[index] !== null);
  if (!onlineIds.length) return new Set();

  const result = await client.query<{ rider_id: string }>(
    `SELECT r.actor_id AS rider_id FROM riders r
     WHERE r.actor_id = ANY($1::uuid[])
       AND (EXISTS (SELECT 1 FROM account_credentials c WHERE c.actor_id=r.actor_id)) = $4::boolean
       AND NOT EXISTS (
         SELECT 1 FROM dispatch_offers o
         WHERE o.order_id = $2 AND o.rider_id = r.actor_id
           AND (o.status = 'PENDING' OR
                COALESCE(o.responded_at, o.created_at) >
                  clock_timestamp() - ($3 * interval '1 second'))
       )
       AND (SELECT count(*) FROM orders
            WHERE assigned_rider_id = r.actor_id AND status IN ('READY', 'PICKED_UP'))
         + (SELECT count(*) FROM dispatch_offers
            WHERE rider_id = r.actor_id AND status = 'PENDING'
              AND expires_at > clock_timestamp()) < r.capacity`,
    [onlineIds, orderId, REOFFER_COOLDOWN_SECONDS, applicationOrder],
  );
  return new Set(result.rows.map(row => row.rider_id));
}

async function reserveNearestRider(
  client: PoolClient,
  orderId: string,
  latitude: number,
  longitude: number,
  radius: number,
  incoming: RouteOrder | null,
  applicationOrder: boolean,
): Promise<OfferResult | null> {
  // Expand the candidate window if the closest riders are full or offline.
  // No arbitrary 100-rider cutoff can starve an otherwise dispatchable order.
  const examined = new Set<string>();
  for (let count = 100; ; count *= 2) {
    const nearby = await redisClient.geoSearchWith(
      RIDER_LOCATIONS_KEY, { longitude, latitude }, { radius, unit: "km" },
      ["WITHDIST"], { SORT: "ASC", COUNT: count },
    );
    const ids = nearby.map(member => member.member).filter(id => !examined.has(id));
    for (const id of ids) examined.add(id);
    const eligible = await findEligibleRiders(client, orderId, ids, applicationOrder);
    for (const id of ids) {
      if (!eligible.has(id)) continue;
      const rider = await lockRider(client, id, true);
      if (!rider || rider.application_rider !== applicationOrder) continue;
      if (!(await redisClient.exists(`riders:online:${id}`))) continue;
      const load = await riderLoad(client, id);
      const currentLoad = load.active + load.reserved;
      if (currentLoad >= rider.capacity) continue;
      // With batching enabled, a rider with one existing commitment is
      // eligible only if the two-order route saves distance and is bounded.
      // Recheck under the existing rider lock; no new locks on other orders.
      if (env.ENABLE_ROUTE_BATCHING && currentLoad > 0) {
        if (currentLoad !== 1 || !incoming) continue;
        const [position, commitments] = await Promise.all([
          riderPosition(id), riderRouteOrders(id, true, client),
        ]);
        if (!position || commitments.length !== 1 || !commitments[0]
          || !compatibleBatch(position, commitments[0], incoming)) continue;
      }
      const result = await client.query<OfferResult>(
        // Record wall time after acquiring the rider lock. The transaction
        // start time (now()) can precede a previous reservation's release.
        `WITH offered AS (SELECT clock_timestamp() AS at)
         INSERT INTO dispatch_offers (order_id, rider_id, created_at, expires_at)
         SELECT $1, $2, at, at + ($3 * interval '1 second') FROM offered
         RETURNING id, order_id, rider_id, expires_at`,
        [orderId, id, OFFER_TTL_SECONDS],
      );
      return result.rows[0];
    }
    if (nearby.length < count) return null;
  }
}

async function createNextOfferForOrder(orderId: string, radiusFloor = 2): Promise<OfferResult | null> {
  return withTransaction(async client => {
    const locked = await lockOrder(client, orderId, true);
    if (!locked || locked.status !== "READY" || locked.assigned_rider_id) return null;

    const result = await client.query<DispatchOrder>(
      `SELECT l.latitude, l.longitude, o.delivery_latitude, o.delivery_longitude, q.search_radius_km,
              q.next_attempt_at <= clock_timestamp() AS due
       FROM dispatch_outbox q
       JOIN orders o ON o.id = q.order_id
       LEFT JOIN restaurant_locations l ON l.restaurant_id = o.restaurant_id
       WHERE q.order_id = $1 AND q.dispatch_completed_at IS NULL`,
      [orderId],
    );
    const order = result.rows[0];
    if (!order) return null;

    // Expiration and replacement happen under the same order lock. An expired
    // offer cannot block the partial unique index or race with acceptance.
    const expired = await client.query(
      `UPDATE dispatch_offers SET status = 'EXPIRED', responded_at = clock_timestamp()
       WHERE order_id = $1 AND status = 'PENDING' AND expires_at <= clock_timestamp()`,
      [orderId],
    );
    const radius = Math.max(radiusFloor, expired.rowCount ? nextRadius(Number(order.search_radius_km)) : Number(order.search_radius_km));
    if (!order.due && !expired.rowCount) return null;
    const pending = await client.query(
      "SELECT 1 FROM dispatch_offers WHERE order_id = $1 AND status = 'PENDING'",
      [orderId],
    );
    if (pending.rowCount) return null;

    const incoming = order.latitude !== null && order.longitude !== null &&
      order.delivery_latitude !== null && order.delivery_longitude !== null
      ? { id: orderId, pickup: { latitude: order.latitude, longitude: order.longitude },
          dropoff: { latitude: order.delivery_latitude, longitude: order.delivery_longitude } }
      : null;
    const offer = order.latitude === null || order.longitude === null
      ? null
      : await reserveNearestRider(client, orderId, order.latitude, order.longitude, radius, incoming, locked.delivery_confirmation_required);

    await client.query(
      `UPDATE dispatch_outbox SET search_radius_km = $2,
        next_attempt_at = COALESCE($3::timestamptz, clock_timestamp() + ($4 * interval '1 second'))
       WHERE order_id = $1`,
      [orderId, offer ? radius : nextRadius(radius), offer?.expires_at ?? null, RETRY_DELAY_SECONDS],
    );
    return offer;
  });
}

export async function dispatchReadyOrder(orderId: string): Promise<boolean> {
  return (await createNextOfferForOrder(orderId)) !== null;
}

export async function dispatchReadyOrders(): Promise<number> {
  const result = await pool.query<DueOrder>(
    `SELECT q.order_id, q.created_at, q.next_attempt_at, l.latitude, l.longitude
     FROM dispatch_outbox q JOIN orders o ON o.id = q.order_id
     LEFT JOIN restaurant_locations l ON l.restaurant_id=o.restaurant_id
     WHERE o.status = 'READY' AND o.assigned_rider_id IS NULL
       AND q.dispatch_completed_at IS NULL
       AND (q.next_attempt_at <= clock_timestamp() OR EXISTS (
         SELECT 1 FROM dispatch_offers WHERE order_id = q.order_id
           AND status = 'PENDING' AND expires_at <= clock_timestamp()
       ))
     ORDER BY q.next_attempt_at, q.created_at LIMIT $1`,
    [env.ENABLE_SURGE_DISPATCH ? BATCH_SIZE * 2 : BATCH_SIZE],
  );
  // A failed pressure sample should degrade to FIFO nearest dispatch,
  // not prevent dispatch itself. The core path is unchanged.
  let ratios = new Map<string, number>();
  if (env.ENABLE_SURGE_DISPATCH) {
    try { ratios = await sampleSurge(result.rows); }
    catch (error) { console.warn("Surge sample unavailable; using nearest dispatch", { name: error instanceof Error ? error.name : "unknown" }); }
  }
  const jobs = (ratios.size ? prioritizeDueOrders(result.rows, ratios) : result.rows).slice(0, BATCH_SIZE);

  let created = 0;
  const errors: unknown[] = [];
  for (let i = 0; i < jobs.length; i += WORKER_CONCURRENCY) {
    const outcomes = await Promise.allSettled(jobs.slice(i, i + WORKER_CONCURRENCY)
      .map(job => createNextOfferForOrder(job.order_id, surgeRadius(ratios.get(orderZone(job)) ?? 0))));
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") errors.push(outcome.reason);
      else if (outcome.value) created++;
    }
  }
  if (errors.length) throw new AggregateError(errors, "Dispatch batch partially failed");
  return created;
}

export type RiderOffer = {
  id: string;
  order_id: string;
  restaurant_id: string;
  total_cents: number;
  expires_at: Date;
};

export async function listRiderOffers(riderId: string): Promise<RiderOffer[]> {
  const result = await pool.query<RiderOffer>(
    `SELECT f.id, f.order_id, o.restaurant_id, o.total_cents, f.expires_at
     FROM dispatch_offers f JOIN orders o ON o.id = f.order_id
     WHERE f.rider_id = $1 AND f.status = 'PENDING' AND f.expires_at > clock_timestamp()
       AND o.status = 'READY' AND o.assigned_rider_id IS NULL
       AND o.delivery_confirmation_required = (EXISTS (SELECT 1 FROM account_credentials c WHERE c.actor_id=f.rider_id))
     ORDER BY f.created_at`,
    [riderId],
  );
  return result.rows;
}

async function ownOfferOrder(client: PoolClient, offerId: string, riderId: string): Promise<string> {
  const result = await client.query<{ order_id: string }>(
    "SELECT order_id FROM dispatch_offers WHERE id = $1 AND rider_id = $2",
    [offerId, riderId],
  );
  if (!result.rows[0]) throw Errors.notFound("Offer");
  return result.rows[0].order_id;
}

export async function acceptRiderOffer(
  offerId: string,
  riderId: string,
): Promise<{ order_id: string; assigned_rider_id: string }> {
  const accepted = await withTransaction(async client => {
    const orderId = await ownOfferOrder(client, offerId, riderId);
    const order = await lockOrder(client, orderId);
    if (!order) throw Errors.notFound("Order");

    const result = await client.query<{ status: string }>(
      "SELECT status FROM dispatch_offers WHERE id = $1 FOR UPDATE", [offerId],
    );
    const offer = result.rows[0];
    if (offer?.status === "ACCEPTED" && order.assigned_rider_id === riderId
      && order.status !== "CANCELLED") {
      return { order_id: orderId, assigned_rider_id: riderId };
    }
    if (offer?.status !== "PENDING" || order.status !== "READY" || order.assigned_rider_id) {
      throw Errors.conflict("OFFER_UNAVAILABLE", "This offer is no longer available");
    }
    const rider = await lockRider(client, riderId);
    if (!rider || (await riderLoad(client, riderId)).active >= rider.capacity) {
      throw Errors.conflict("RIDER_AT_CAPACITY", "Rider capacity is full");
    }
    if (rider.application_rider !== order.delivery_confirmation_required) {
      throw Errors.conflict("OFFER_UNAVAILABLE", "This offer is no longer available");
    }
    if (!(await redisClient.exists(`riders:online:${riderId}`))) {
      throw Errors.conflict("RIDER_OFFLINE", "Rider location is stale");
    }

    // Use DB wall time AFTER waiting for locks, not transaction start time.
    const changed = await client.query(
      `UPDATE dispatch_offers SET status = 'ACCEPTED', responded_at = clock_timestamp()
       WHERE id = $1 AND status = 'PENDING' AND expires_at > clock_timestamp()`,
      [offerId],
    );
    if (!changed.rowCount) throw Errors.conflict("OFFER_UNAVAILABLE", "This offer is no longer available");
    await client.query("UPDATE orders SET assigned_rider_id = $2 WHERE id = $1", [orderId, riderId]);
    await client.query("UPDATE dispatch_outbox SET dispatch_completed_at = clock_timestamp() WHERE order_id = $1", [orderId]);
    return { order_id: orderId, assigned_rider_id: riderId };
  });
  await publishOrderTrackingUpdate(accepted.order_id, "assignment");
  return accepted;
}

export async function declineRiderOffer(offerId: string, riderId: string): Promise<void> {
  await withTransaction(async client => {
    const orderId = await ownOfferOrder(client, offerId, riderId);
    await lockOrder(client, orderId);
    const result = await client.query(
      `UPDATE dispatch_offers SET status = 'DECLINED', responded_at = clock_timestamp()
       WHERE id = $1 AND status = 'PENDING' AND expires_at > clock_timestamp()`, [offerId],
    );
    if (!result.rowCount) return;
    await client.query(
      `UPDATE dispatch_outbox SET next_attempt_at = clock_timestamp()
       WHERE order_id = $1 AND dispatch_completed_at IS NULL`, [orderId],
    );
  });
}

export const dispatchOfferPolicy = {
  firstSearchRadiusKm: RADIUS_STEPS_KM[0],
  maxSearchRadiusKm: RADIUS_STEPS_KM[RADIUS_STEPS_KM.length - 1],
  offerTtlSeconds: OFFER_TTL_SECONDS,
};
