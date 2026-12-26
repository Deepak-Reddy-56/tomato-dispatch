import { redisClient } from "../../config/redis.js";
import { deliveryFixKey, DELIVERY_FIX_MAX_AGE_MS } from "./deliveryFix.js";
import { riderLocationChannel } from "../orders/trackingHub.js";

const RIDER_LOCATIONS_KEY = "riders:locations";
const RIDER_LAST_SEEN_KEY = "riders:last-seen";
const RIDER_ONLINE_PREFIX = "riders:online:";
export const RIDER_ONLINE_TTL_SECONDS = 60;

export interface RiderLocation {
  riderId: string;
  longitude: number;
  latitude: number;
  deliveryFix?: { accuracy_m: number; fix_age_ms: number };
}

export async function updateRiderLocations(
  locations: RiderLocation[],
): Promise<void> {
  if (locations.length === 0) {
    return;
  }

  const transaction = redisClient.multi();
  transaction.geoAdd(
    RIDER_LOCATIONS_KEY,
    locations.map(({ riderId, longitude, latitude }) => ({
      member: riderId,
      longitude,
      latitude,
    })),
  );

  const now = Date.now();
  transaction.zAdd(RIDER_LAST_SEEN_KEY, locations.map(({ riderId }) => ({ score: now, value: riderId })));
  for (const { riderId, latitude, longitude, deliveryFix } of locations) {
    // The latest sample supersedes any earlier proof. The proof is deliberately
    // short-lived and private, separate from dispatch GEO and online TTL.
    if (deliveryFix && deliveryFix.fix_age_ms < DELIVERY_FIX_MAX_AGE_MS) {
      transaction.set(deliveryFixKey(riderId), JSON.stringify({
        latitude, longitude, accuracy_m: deliveryFix.accuracy_m,
        sampled_at_ms: now - deliveryFix.fix_age_ms,
      }), { PX: DELIVERY_FIX_MAX_AGE_MS - deliveryFix.fix_age_ms });
    } else {
      transaction.del(deliveryFixKey(riderId));
    }
    transaction.set(
      `${RIDER_ONLINE_PREFIX}${riderId}`,
      "1",
      { EX: RIDER_ONLINE_TTL_SECONDS },
    );
    transaction.publish(riderLocationChannel(riderId), "location");
  }

  await transaction.exec();
}

export async function isRiderOnline(riderId: string): Promise<boolean> {
  return (await redisClient.exists(`${RIDER_ONLINE_PREFIX}${riderId}`)) === 1;
}

export async function removeRiderLocations(riderIds: string[]): Promise<void> {
  if (riderIds.length === 0) {
    return;
  }

  const transaction = redisClient.multi();
  transaction.zRem(RIDER_LOCATIONS_KEY, riderIds);
  transaction.zRem(RIDER_LAST_SEEN_KEY, riderIds);
  transaction.del(riderIds.flatMap(riderId => [`${RIDER_ONLINE_PREFIX}${riderId}`, deliveryFixKey(riderId)]));
  await transaction.exec();
}

// TTL is authoritative. The atomic sweep cannot remove a rider that has
// pinged concurrently, and old GEO members cannot grow without bound.
export async function pruneStaleRiderLocations(): Promise<void> {
  await redisClient.eval(`
    local stale = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 250)
    for _, id in ipairs(stale) do
      if redis.call('EXISTS', ARGV[2] .. id) == 0 then
        redis.call('ZREM', KEYS[1], id)
        redis.call('ZREM', KEYS[2], id)
        redis.call('PUBLISH', 'riders:' .. id .. ':location', 'offline')
      end
    end
    return #stale
  `, { keys: [RIDER_LAST_SEEN_KEY, RIDER_LOCATIONS_KEY],
    arguments: [String(Date.now() - RIDER_ONLINE_TTL_SECONDS * 1000), RIDER_ONLINE_PREFIX] });
}
