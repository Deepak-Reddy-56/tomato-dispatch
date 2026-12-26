import { distanceKm, type Point } from "../dispatch/routePlanner.js";
import { Errors } from "../../utils/errors.js";

// Distance plus reported accuracy must fit inside the 250 m perimeter.
// Never increase the perimeter to compensate for a poor GPS fix.
export const DELIVERY_RADIUS_M = 250;
export function assertDeliveryProximity(
  fix: Point & { accuracy_m: number; sampled_at_ms: number },
  destination: Point,
  now: number,
  maxAgeMs: number,
  maxAccuracyM: number,
): void {
  if (fix.sampled_at_ms > now || now - fix.sampled_at_ms >= maxAgeMs) {
    throw Errors.conflict("DELIVERY_GPS_STALE", "Rider location is stale. Keep location sharing on and retry.");
  }
  if (fix.accuracy_m > maxAccuracyM) {
    throw Errors.conflict("DELIVERY_GPS_INACCURATE", "GPS accuracy is too low. Move to an open area and retry.");
  }
  if (distanceKm(fix, destination) * 1000 + fix.accuracy_m > DELIVERY_RADIUS_M) {
    throw Errors.conflict("DELIVERY_TOO_FAR", "The rider must be within 250 metres of the delivery location.");
  }
}
