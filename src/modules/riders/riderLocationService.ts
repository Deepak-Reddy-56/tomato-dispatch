import { redisClient } from "../../config/redis.js";
import { publishRiderTrackingUpdates } from "../orders/orderTrackingService.js";

const RIDER_LOCATIONS_KEY = "riders:locations";
const RIDER_ONLINE_PREFIX = "riders:online:";
export const RIDER_ONLINE_TTL_SECONDS = 60;

export interface RiderLocation {
  riderId: string;
  longitude: number;
  latitude: number;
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

  for (const { riderId } of locations) {
    transaction.set(
      `${RIDER_ONLINE_PREFIX}${riderId}`,
      "1",
      { EX: RIDER_ONLINE_TTL_SECONDS },
    );
  }

  await transaction.exec();

  await Promise.all(
    locations.map(({ riderId }) => publishRiderTrackingUpdates(riderId)),
  );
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
  transaction.del(riderIds.map((riderId) => `${RIDER_ONLINE_PREFIX}${riderId}`));
  await transaction.exec();
}
