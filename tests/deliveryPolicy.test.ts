import assert from "node:assert/strict";
import { test } from "node:test";
import { assertDeliveryProximity } from "../src/modules/orders/deliveryPolicy.js";
import { AppError } from "../src/utils/errors.js";

const destination = { latitude: 0, longitude: 0 };
const now = 1_000_000;
const at = (metres: number, accuracy_m: number, age = 0) => ({
  latitude: metres / (6371000 * Math.PI / 180),
  longitude: 0, accuracy_m, sampled_at_ms: now - age,
});
const check = (fix: ReturnType<typeof at>) => assertDeliveryProximity(fix,destination,now,20_000,100);
const rejects = (fix: ReturnType<typeof at>, code: string) => assert.throws(
  () => check(fix), (e: unknown) => e instanceof AppError && e.code === code,
);
test("handoff checks the radius and reported GPS uncertainty without expanding the perimeter", () => {
  check(at(200,49));
  check(at(249,0));
  rejects(at(200,51),"DELIVERY_TOO_FAR");
  rejects(at(251,0),"DELIVERY_TOO_FAR");
  rejects(at(0,101),"DELIVERY_GPS_INACCURATE");
});
test("handoff fails closed on stale or future GPS fixes", () => {
  check(at(0,1,19_999));
  rejects(at(0,1,20_000),"DELIVERY_GPS_STALE");
  rejects(at(0,1,-1),"DELIVERY_GPS_STALE");
});
