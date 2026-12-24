import { pool, withTransaction } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import { Errors } from "../../utils/errors.js";
import type { PoolClient } from "pg";
import { publishOrderTrackingUpdate } from "../orders/orderTrackingService.js";

const RIDER_LOCATIONS_KEY = "riders:locations";
const OFFER_TTL_SECONDS = 30;
const RETRY_DELAY_SECONDS = 15;
const RADIUS_STEPS_KM = [2, 5, 10, 20];

type DispatchOrder = {
  order_id: string;
  restaurant_id: string;
  latitude: number | null;
  longitude: number | null;
  search_radius_km: string;
};

type NearbyRider = {
  riderId: string;
  distanceKm: number;
};

type OfferResult = {
  id: string;
  order_id: string;
  rider_id: string;
  expires_at: Date;
};

function nextRadius(currentRadius: number): number {
  const next = RADIUS_STEPS_KM.find((radius) => radius > currentRadius);
  return next ?? RADIUS_STEPS_KM[RADIUS_STEPS_KM.length - 1];
}

async function findEligibleRiders(
  client: PoolClient,
  orderId: string,
  nearbyRiders: NearbyRider[],
): Promise<Set<string>> {
  const onlineRiderIds = (
    await Promise.all(
      nearbyRiders.map(async ({ riderId }) =>
        (await redisClient.exists(`riders:online:${riderId}`)) === 1
          ? riderId
          : null,
      ),
    )
  ).filter((riderId): riderId is string => riderId !== null);

  if (onlineRiderIds.length === 0) {
    return new Set();
  }

  const result = await client.query<{ rider_id: string }>(
    `SELECT riders.actor_id AS rider_id
     FROM riders
     JOIN actors ON actors.id = riders.actor_id AND actors.role = 'rider'
     LEFT JOIN orders AS active_orders
       ON active_orders.assigned_rider_id = riders.actor_id
      AND active_orders.status IN ('READY', 'PICKED_UP')
     WHERE riders.actor_id = ANY($1::uuid[])
       AND NOT EXISTS (
         SELECT 1
         FROM dispatch_offers
         WHERE order_id = $2
           AND rider_id = riders.actor_id
       )
     GROUP BY riders.actor_id, riders.capacity
     HAVING count(active_orders.id) < riders.capacity`,
    [onlineRiderIds, orderId],
  );
  return new Set(result.rows.map((row) => row.rider_id));
}

async function createNextOfferForOrder(orderId: string): Promise<OfferResult | null> {
  return withTransaction(async (client) => {
    const result = await client.query<DispatchOrder>(
      `SELECT orders.id AS order_id,
              orders.restaurant_id,
              restaurant_locations.latitude,
              restaurant_locations.longitude,
              dispatch_outbox.search_radius_km
       FROM orders
       JOIN dispatch_outbox ON dispatch_outbox.order_id = orders.id
       LEFT JOIN restaurant_locations
         ON restaurant_locations.restaurant_id = orders.restaurant_id
       WHERE orders.id = $1
         AND orders.status = 'READY'
         AND orders.assigned_rider_id IS NULL
         AND dispatch_outbox.dispatch_completed_at IS NULL
         AND dispatch_outbox.next_attempt_at <= now()
       FOR UPDATE OF orders, dispatch_outbox`,
      [orderId],
    );
    const order = result.rows[0];
    if (!order) {
      return null;
    }

    const pending = await client.query(
      `SELECT 1 FROM dispatch_offers
       WHERE order_id = $1 AND status = 'PENDING' AND expires_at > now()`,
      [orderId],
    );
    if (pending.rowCount) {
      return null;
    }

    if (order.latitude === null || order.longitude === null) {
      await client.query(
        `UPDATE dispatch_outbox
         SET next_attempt_at = now() + ($2 * interval '1 second')
         WHERE order_id = $1`,
        [orderId, RETRY_DELAY_SECONDS],
      );
      return null;
    }

    const nearby = await redisClient.geoSearchWith(
      RIDER_LOCATIONS_KEY,
      { longitude: order.longitude, latitude: order.latitude },
      { radius: Number(order.search_radius_km), unit: "km" },
      ["WITHDIST"],
      { SORT: "ASC", COUNT: 100 },
    );
    const eligible = await findEligibleRiders(
      client,
      orderId,
      nearby.map((member) => ({
        riderId: member.member,
        distanceKm: Number(member.distance),
      })),
    );
    const candidate = nearby.find((member) => eligible.has(member.member));

    if (!candidate) {
      await client.query(
        `UPDATE dispatch_outbox
         SET search_radius_km = $2,
             next_attempt_at = now() + ($3 * interval '1 second')
         WHERE order_id = $1`,
        [orderId, nextRadius(Number(order.search_radius_km)), RETRY_DELAY_SECONDS],
      );
      return null;
    }

    const offer = await client.query<OfferResult>(
      `INSERT INTO dispatch_offers (order_id, rider_id, expires_at)
       VALUES ($1, $2, now() + ($3 * interval '1 second'))
       RETURNING id, order_id, rider_id, expires_at`,
      [orderId, candidate.member, OFFER_TTL_SECONDS],
    );
    return offer.rows[0];
  });
}

async function expireOffersAndAdvanceSearch(orderId?: string): Promise<number> {
  const result = await pool.query(
    `WITH expired AS (
       UPDATE dispatch_offers
       SET status = 'EXPIRED', responded_at = now()
       WHERE status = 'PENDING' AND expires_at <= now()
       RETURNING order_id
     )
     UPDATE dispatch_outbox
     SET search_radius_km = CASE
           WHEN search_radius_km < 5 THEN 5
           WHEN search_radius_km < 10 THEN 10
           ELSE 20
         END,
         next_attempt_at = now()
     FROM expired
     WHERE dispatch_outbox.order_id = expired.order_id
       AND dispatch_outbox.dispatch_completed_at IS NULL
       AND ($1::uuid IS NULL OR dispatch_outbox.order_id = $1)`,
    [orderId ?? null],
  );
  return result.rowCount ?? 0;
}

export async function dispatchReadyOrder(orderId: string): Promise<boolean> {
  await expireOffersAndAdvanceSearch(orderId);
  return (await createNextOfferForOrder(orderId)) !== null;
}

export async function dispatchReadyOrders(): Promise<number> {
  await expireOffersAndAdvanceSearch();
  const result = await pool.query<{ order_id: string }>(
    `SELECT orders.id AS order_id
     FROM orders
     JOIN dispatch_outbox ON dispatch_outbox.order_id = orders.id
     WHERE orders.status = 'READY'
       AND orders.assigned_rider_id IS NULL
       AND dispatch_outbox.dispatch_completed_at IS NULL
       AND dispatch_outbox.next_attempt_at <= now()
       AND NOT EXISTS (
         SELECT 1
         FROM dispatch_offers
         WHERE dispatch_offers.order_id = orders.id
           AND dispatch_offers.status = 'PENDING'
           AND dispatch_offers.expires_at > now()
       )
     ORDER BY dispatch_outbox.created_at
     LIMIT 50`,
  );

  let created = 0;
  for (const { order_id } of result.rows) {
    if (await createNextOfferForOrder(order_id)) {
      created += 1;
    }
  }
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
    `SELECT dispatch_offers.id,
            dispatch_offers.order_id,
            orders.restaurant_id,
            orders.total_cents,
            dispatch_offers.expires_at
     FROM dispatch_offers
     JOIN orders ON orders.id = dispatch_offers.order_id
     WHERE dispatch_offers.rider_id = $1
       AND dispatch_offers.status = 'PENDING'
       AND dispatch_offers.expires_at > now()
     ORDER BY dispatch_offers.created_at`,
    [riderId],
  );
  return result.rows;
}

export async function acceptRiderOffer(
  offerId: string,
  riderId: string,
): Promise<{ order_id: string; assigned_rider_id: string }> {
  const acceptedOrder = await withTransaction(async (client) => {
    const result = await client.query<{
      id: string;
      order_id: string;
      rider_id: string;
      status: string;
      expires_at: Date;
      assigned_rider_id: string | null;
      order_status: string;
    }>(
      `SELECT dispatch_offers.id,
              dispatch_offers.order_id,
              dispatch_offers.rider_id,
              dispatch_offers.status,
              dispatch_offers.expires_at,
              orders.assigned_rider_id,
              orders.status AS order_status
       FROM dispatch_offers
       JOIN orders ON orders.id = dispatch_offers.order_id
       WHERE dispatch_offers.id = $1
       FOR UPDATE OF dispatch_offers, orders`,
      [offerId],
    );
    const offer = result.rows[0];
    if (!offer || offer.rider_id !== riderId) {
      throw Errors.notFound("Offer");
    }

    if (offer.status === "ACCEPTED" && offer.assigned_rider_id === riderId) {
      return { order_id: offer.order_id, assigned_rider_id: riderId };
    }
    if (
      offer.status !== "PENDING" ||
      offer.expires_at <= new Date() ||
      offer.order_status !== "READY" ||
      offer.assigned_rider_id !== null
    ) {
      throw Errors.conflict("OFFER_UNAVAILABLE", "This offer is no longer available");
    }

    const capacity = await client.query<{ capacity: number }>(
      `SELECT capacity FROM riders WHERE actor_id = $1 FOR UPDATE`,
      [riderId],
    );
    const activeOrders = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM orders
       WHERE assigned_rider_id = $1 AND status IN ('READY', 'PICKED_UP')`,
      [riderId],
    );
    if (
      !capacity.rows[0] ||
      activeOrders.rows[0].count >= capacity.rows[0].capacity
    ) {
      throw Errors.conflict("RIDER_AT_CAPACITY", "Rider capacity is full");
    }

    await client.query(
      `UPDATE orders SET assigned_rider_id = $2 WHERE id = $1`,
      [offer.order_id, riderId],
    );
    await client.query(
      `UPDATE dispatch_offers
       SET status = 'ACCEPTED', responded_at = now()
       WHERE id = $1`,
      [offerId],
    );
    await client.query(
      `UPDATE dispatch_outbox
       SET dispatch_completed_at = now()
       WHERE order_id = $1`,
      [offer.order_id],
    );
    return { order_id: offer.order_id, assigned_rider_id: riderId };
  });
  await publishOrderTrackingUpdate(acceptedOrder.order_id, "assignment");
  return acceptedOrder;
}

export async function declineRiderOffer(
  offerId: string,
  riderId: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const result = await client.query<{ order_id: string; status: string }>(
      `SELECT order_id, status FROM dispatch_offers
       WHERE id = $1 AND rider_id = $2
       FOR UPDATE`,
      [offerId, riderId],
    );
    const offer = result.rows[0];
    if (!offer) {
      throw Errors.notFound("Offer");
    }
    if (offer.status !== "PENDING") {
      return;
    }

    await client.query(
      `UPDATE dispatch_offers
       SET status = 'DECLINED', responded_at = now()
       WHERE id = $1`,
      [offerId],
    );
    await client.query(
      `UPDATE dispatch_outbox
       SET search_radius_km = CASE
             WHEN search_radius_km < 5 THEN 5
             WHEN search_radius_km < 10 THEN 10
             ELSE 20
           END,
           next_attempt_at = now()
       WHERE order_id = $1 AND dispatch_completed_at IS NULL`,
      [offer.order_id],
    );
  });
}

export const dispatchOfferPolicy = {
  firstSearchRadiusKm: RADIUS_STEPS_KM[0],
  maxSearchRadiusKm: RADIUS_STEPS_KM[RADIUS_STEPS_KM.length - 1],
  offerTtlSeconds: OFFER_TTL_SECONDS,
};
