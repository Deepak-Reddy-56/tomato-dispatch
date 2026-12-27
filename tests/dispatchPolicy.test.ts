import assert from "node:assert/strict";
import { test } from "node:test";
import { compatibleBatch, compatibleRouteBatch, distanceKm, shortestRoute, type RouteOrder } from "../src/modules/dispatch/routePlanner.js";
import { orderZone, pressure, prioritizeDueOrders, surgeRadius, type DueOrder } from "../src/modules/dispatch/surgePolicy.js";

const origin = { latitude: 12.97, longitude: 77.59 };
const point = (lng: number) => ({ latitude: origin.latitude, longitude: origin.longitude + lng });
const order = (id: string, pickup: number, dropoff: number): RouteOrder =>
  ({ id, pickup: point(pickup), dropoff: point(dropoff) });

test("two aligned orders share a legal low-detour route", () => {
  const a = order("a", 0.001, 0.018);
  const b = order("b", 0.002, 0.019);
  const combined = compatibleBatch(origin, a, b);
  assert.ok(combined);
  for (const id of ["a", "b"]) {
    assert.ok(combined.stops.findIndex(s => s.order_id === id && s.action === "PICKUP") <
      combined.stops.findIndex(s => s.order_id === id && s.action === "DROPOFF"));
  }
  assert.ok(combined.distance_km < shortestRoute(origin, [a]).distance_km + shortestRoute(origin, [b]).distance_km);
});

test("opposing delivery directions cannot be batched without extra travel", () => {
  assert.equal(compatibleBatch(origin, order("a", 0, 0.025), order("b", 0, -0.025)), null);
});

test("already picked up order does not get another pickup stop", () => {
  const a: RouteOrder = { id: "a", pickup: null, dropoff: point(0.019) };
  const plan = shortestRoute(origin, [a, order("b", 0.001, 0.020)]);
  assert.equal(plan.stops.length, 3);
  assert.equal(plan.stops.filter(s => s.order_id === "a").length, 1);
  assert.ok(distanceKm(origin, a.dropoff) > 0);
});

test("surge radius reflects demand per available slot and caps radius", () => {
  assert.equal(surgeRadius(pressure(2, 4)), 2);
  assert.equal(surgeRadius(pressure(6, 2)), 5);
  assert.equal(surgeRadius(pressure(20, 0)), 10);
});

test("surge gives priority to pressure but cannot starve an old order", () => {
  const now = Date.now();
  const job = (id: string, old: boolean, longitude: number): DueOrder => ({
    order_id: id, latitude: 12.97, longitude, created_at: new Date(now - (old ? 60_000 : 500)),
    next_attempt_at: new Date(now - 100),
  });
  const old = job("old", true, 77.51);
  const recent = job("recent", false, 77.51);
  const surge = job("surge", false, 77.61);
  assert.deepEqual(prioritizeDueOrders([recent, surge, old],
    new Map([[orderZone(surge), 4], [orderZone(old), 0.1]]), now).map(o => o.order_id),
  ["old", "surge", "recent"]);
});

test("capacity-five aligned route is bounded, deterministic and pickup-before-dropoff", () => {
  const orders = Array.from({ length: 5 }, (_, i) => order(String(i), 0, 0.017 + i * 0.0005));
  const plan = compatibleRouteBatch(origin, orders.slice(0, 4), orders[4]);
  assert.ok(plan);
  assert.deepEqual(plan, compatibleRouteBatch(origin, orders.slice(0, 4), orders[4]));
  assert.equal(plan.stops.length, 10);
  for (const order of orders) {
    assert.deepEqual(plan.stops.filter(s => s.order_id === order.id).map(s => s.action), ["PICKUP", "DROPOFF"]);
  }
  assert.equal(compatibleRouteBatch(origin, orders, order("opposite", 0, -0.04)), null);
});

test("capacity 100 remains bounded without factorial route enumeration", () => {
  const orders = Array.from({ length: 100 }, (_, i) => order(String(i), 0, .01 + i * .00001));
  const plan = shortestRoute(origin, orders);
  assert.equal(plan.stops.length, 200);
  assert.ok(plan.distance_km > 0);
});
