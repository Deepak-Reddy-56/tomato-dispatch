import { z } from "zod";
import { redisClient } from "../../config/redis.js";
import { Errors } from "../../utils/errors.js";

export const DELIVERY_FIX_MAX_AGE_MS = 20_000;
export const DELIVERY_FIX_MAX_ACCURACY_M = 100;
export const deliveryFixKey = (id: string) => "riders:delivery-fix:" + id;

export const deliveryFixSchema = z.object({
  latitude: z.number().min(-85.05112878).max(85.05112878),
  longitude: z.number().min(-180).max(180),
  accuracy_m: z.number().min(0).max(1000000),
  sampled_at_ms: z.number().int().nonnegative(),
});

export type DeliveryFix = z.infer<typeof deliveryFixSchema>;

export async function getDeliveryFix(riderId: string): Promise<DeliveryFix> {
  let raw: string | null;
  try {
    raw = await redisClient.get(deliveryFixKey(riderId));
  } catch {
    throw Errors.conflict("DELIVERY_GPS_UNAVAILABLE", "Rider location is temporarily unavailable. Please retry.");
  }
  if (raw) {
    try {
      const parsed = deliveryFixSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch { /* Invalid or missing fix fails closed. */ }
  }
  throw Errors.conflict("DELIVERY_GPS_UNAVAILABLE", "A fresh rider GPS location is required. Keep location sharing on.");
}
