import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, it } from "node:test";

process.env.ENABLE_EVAL_HOOKS = "true";
process.env.ENABLE_ROUTE_BATCHING = "true";
const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/config/database.js");
const { dispatchReadyOrder } = await import("../src/modules/dispatch/dispatchOfferService.js");
const { removeRiderLocations } = await import("../src/modules/riders/riderLocationService.js");
const { changeOrderStatus } = await import("../src/modules/orders/orderService.js");
const { riderCapacity } = await import("../src/modules/riders/riderCapacityService.js");
const { sampleSurge, getSurgeSample } = await import("../src/modules/dispatch/surgeService.js");

type Actor = { id: string; token: string };
type Offer = { offer_id: string; order_id: string };
let app: Awaited<ReturnType<typeof buildApp>>;
let actors: { riders: Actor[]; restaurants: Actor[]; customers: Actor[] };
const orders: string[] = [];
const near = { lat: 48.01, lng: 12.01 };
const auth = (actor: Actor) => ({ authorization: `Bearer ${actor.token}` });

before(async () => {
  app = await buildApp({ logger: false });
  const seed = await app.inject({ method: "POST", url: "/api/eval/actors", remoteAddress: "192.0.2.55",
    payload: { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 2 } });
  assert.equal(seed.statusCode, 200, seed.body);
  actors = seed.json();
  for (const lng of [12.04, 12.041, 11.98]) {
    const { rows: [row] } = await pool.query<{ id: string }>(
      `INSERT INTO orders (customer_id, restaurant_id, delivery_latitude, delivery_longitude,
          total_cents, idempotency_key, payment_status)
        VALUES ($1,$2,$3,$4,500,$5,'SUCCEEDED') RETURNING id`,
      [actors.customers[0].id, actors.restaurants[0].id, near.lat, lng, randomUUID()]);
    orders.push(row.id);
    const restaurant = { sub: actors.restaurants[0].id, role: "restaurant" } as const;
    await changeOrderStatus(row.id, "ACCEPTED", restaurant);
    await changeOrderStatus(row.id, "READY", restaurant);
  }
});

after(async () => {
  if (actors) {
    await removeRiderLocations(actors.riders.map(r => r.id));
    await pool.query("DELETE FROM orders WHERE id=ANY($1::uuid[])", [orders]);
    await pool.query("DELETE FROM menu_items WHERE restaurant_id=$1", [actors.restaurants[0].id]);
    await pool.query("DELETE FROM actors WHERE id=ANY($1::uuid[])", [
      [...actors.riders, ...actors.restaurants, ...actors.customers].map(a => a.id)]);
  }
  await app?.close();
  await pool.end();
});

async function accept(orderId: string) {
  const rider = actors.riders[0];
  const offers = await app.inject({ method: "GET", url: `/api/riders/${rider.id}/offers`, headers: auth(rider) });
  const offer = (offers.json().offers as Offer[]).find(o => o.order_id === orderId);
  assert.ok(offer);
  const response = await app.inject({ method: "POST", url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, headers: auth(rider) });
  assert.equal(response.statusCode, 200, response.body);
}

it("batches two aligned orders, rejects a divergent route and retains capacity and ownership", async () => {
  assert.ok(await dispatchReadyOrder(orders[0]));
  await accept(orders[0]);
  assert.equal(await dispatchReadyOrder(orders[2]), false, "Divergent direction must not join active route");
  const results = await Promise.all([dispatchReadyOrder(orders[1]), dispatchReadyOrder(orders[1])]);
  assert.equal(results.filter(Boolean).length, 1);
  await accept(orders[1]);
  const rider = actors.riders[0];
  const response = await app.inject({ method: "GET", url: `/api/riders/${rider.id}/route`, headers: auth(rider) });
  assert.equal(response.statusCode, 200, response.body);
  const route = response.json();
  assert.equal(route.order_count, 2);
  assert.equal(route.route.stops.length, 4);
  for (const id of orders.slice(0, 2)) {
    const events = route.route.stops.filter((s: { order_id: string }) => s.order_id === id);
    assert.deepEqual(events.map((s: { action: string }) => s.action), ["PICKUP", "DROPOFF"]);
  }
  const outsider = await app.inject({ method: "GET", url: `/api/riders/${rider.id}/route`, headers: auth(actors.customers[0]) });
  assert.equal(outsider.statusCode, 403);
  const snapshot = await app.inject({ method: "GET", url: `/api/orders/${orders[0]}/tracking`, headers: auth(actors.customers[0]) });
  assert.equal(snapshot.statusCode, 200);
  assert.equal(snapshot.json().eta_status, "approximate");
  assert.ok(Number.isFinite(snapshot.json().eta_minutes));
  const now = new Date();
  await sampleSurge(Array.from({ length: 8 }, (_, i) => ({
    order_id: String(i), latitude: near.lat, longitude: near.lng, created_at: now, next_attempt_at: now,
  })));
  const surge = getSurgeSample()!;
  assert.equal(surge.zones[0].free_slots, 0);
  assert.equal(surge.zones[0].search_radius_km, 10);
});

it("keeps the evaluator policy available without exposing the administrator demo", async () => {
  const home = await app.inject({ method: "GET", url: "/" });
  assert.equal(home.statusCode, 302);
  assert.equal(home.headers.location, "/app/");
  const demo = await app.inject({ method: "GET", url: "/live-demo" });
  assert.equal(demo.statusCode, 302);
  assert.equal(demo.headers.location, "/app/login");
  for (const url of ["/demo/app.js", "/demo/style.css"]) {
    const asset = await app.inject({ method: "GET", url, headers: auth(actors.riders[0]) });
    assert.equal(asset.statusCode, 401);
    assert.equal(asset.headers["cache-control"], "no-store");
  }
  const policy = await app.inject({ method: "GET", url: "/api/eval/dispatch-policy" });
  assert.equal(policy.statusCode, 200);
  assert.equal(policy.json().route_batching, true);
});

it("expanded capacity supports five aligned commitments and rejects a racing reduction", async () => {
  const rider = actors.riders[0];
  assert.equal((await riderCapacity(rider.id, 5)).capacity, 5);
  for (const lng of [12.042, 12.043, 12.044]) {
    const { rows: [row] } = await pool.query<{ id: string }>(
      `INSERT INTO orders (customer_id, restaurant_id, delivery_latitude, delivery_longitude,
        total_cents, idempotency_key, payment_status)
        VALUES ($1,$2,$3,$4,500,$5,'SUCCEEDED') RETURNING id`,
      [actors.customers[0].id, actors.restaurants[0].id, near.lat, lng, randomUUID()]);
    orders.push(row.id);
    const restaurant = { sub: actors.restaurants[0].id, role: "restaurant" } as const;
    await changeOrderStatus(row.id, "ACCEPTED", restaurant);
    await changeOrderStatus(row.id, "READY", restaurant);
    assert.ok(await dispatchReadyOrder(row.id));
    const [reduction, accepted] = await Promise.allSettled([riderCapacity(rider.id, 1), accept(row.id)]);
    assert.equal(reduction.status, "rejected");
    assert.equal(accepted.status, "fulfilled");
  }
  assert.deepEqual(await riderCapacity(rider.id), { capacity: 5, active: 5, reserved: 0, available: 0 });
  const route = await app.inject({ method: "GET", url: `/api/riders/${rider.id}/route`, headers: auth(rider) });
  assert.equal(route.json().route.stops.length, 10);
  assert.equal(route.json().order_count, 5);
});
