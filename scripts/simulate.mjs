import { randomUUID, createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { env } from "../src/config/env.js";

const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
for (const url of [env.DATABASE_URL, env.REDIS_URL]) {
  if (!local.has(new URL(url).hostname)) throw new Error("Simulator requires disposable loopback datastores");
}
if (!env.ENABLE_EVAL_HOOKS) throw new Error("Set ENABLE_EVAL_HOOKS=true for the simulator");
function bounded(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} must be between 1 and ${max}`);
  return value;
}
const count = bounded("SIM_ORDERS", 200, 1000);
const riderCount = bounded("SIM_RIDERS", 100, 500);
const riderCapacity = bounded("SIM_RIDER_CAPACITY", 2, 100);
const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");
const { startDispatchOutboxWorker } = await import("../src/modules/dispatch/dispatchOutboxWorker.js");
const { removeRiderLocations } = await import("../src/modules/riders/riderLocationService.js");
const app = await buildApp({ logger: false });
startDispatchOutboxWorker(app);
const base = await app.listen({ host: "127.0.0.1", port: 0 });
let actors;
const placed = new Map();
const assigned = new Map();
const delivered = new Set();
const latencies = [];
const started = performance.now();
const deadline = started + 120_000;
let stop = false;
let riderWork;
let riderError;

async function request(path, method = "GET", token, body, extra = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
function status(id, token, value) {
  return request(`/api/orders/${id}/status`, "POST", token, { status: value });
}
async function parallel(items, concurrency, task) {
  let next = 0;
  const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!stop && next < items.length) await task(items[next++]);
  }));
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}

try {
  actors = await request("/api/eval/actors", "POST", undefined, {
    riders: riderCount, restaurants: 10, customers: 20,
    near: { lat: 12.97, lng: 77.59 }, rider_capacity: riderCapacity,
  });
  const menus = await Promise.all(actors.restaurants.map(restaurant =>
    request(`/api/restaurants/${restaurant.id}/menu`, "GET", restaurant.token)));

  // Each rider independently polls offers, moves every five seconds and completes
  // deliveries. The configured capacity bounds live offers/assignments per rider.
  async function riderLoop(rider, index) {
    let lastPing = 0;
    while (!stop && performance.now() < deadline) {
      if (Date.now() - lastPing >= 5000) {
        const offset = Math.sin(Date.now() / 10_000 + index) * 0.006;
        await request(`/api/riders/${rider.id}/location`, "POST", rider.token,
          { lat: 12.97 + offset, lng: 77.59 + offset });
        lastPing = Date.now();
      }
      const { offers } = await request(`/api/riders/${rider.id}/offers`, "GET", rider.token);
      assert.ok(offers.length <= rider.capacity, "Pending offers exceed rider capacity");
      for (const offer of offers) {
        const result = await request(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, "POST", rider.token);
        assert.equal(result.assigned_rider_id, rider.id);
        assert.ok(!assigned.has(offer.order_id), "Order accepted more than once");
        assigned.set(offer.order_id, rider.id);
        latencies.push(performance.now() - (placed.get(offer.order_id) ?? started));
      }
      // Accept the whole batch first to exercise the configured capacity concurrently.
      await Promise.all(offers.map(async offer => {
        await status(offer.order_id, rider.token, "PICKED_UP");
        await sleep(100);
        await status(offer.order_id, rider.token, "DELIVERED");
        delivered.add(offer.order_id);
      }));
      await sleep(450);
    }
  }
  riderWork = Promise.allSettled(actors.riders.map(async (rider, index) => {
    try { await riderLoop(rider, index); }
    catch (error) { riderError ??= error; stop = true; }
  }));
  await parallel(Array.from({ length: count }, (_, i) => i), 25, async i => {
    const restaurant = actors.restaurants[i % actors.restaurants.length];
    const customer = actors.customers[i % actors.customers.length];
    const order = await request("/api/orders", "POST", customer.token, {
      restaurant_id: restaurant.id, delivery_location: { latitude: 12.98, longitude: 77.60 },
      items: [{ menu_item_id: menus[i % menus.length].items[0].id, quantity: 1 }],
    }, { "Idempotency-Key": randomUUID() });
    const body = JSON.stringify({ id: randomUUID(), type: "payment.succeeded", data: { order_id: order.id, amount: order.total } });
    const t = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", env.WEBHOOK_SECRET).update(`${t}.${body}`).digest("hex");
    await request("/api/payments/webhook", "POST", undefined, body, { "X-Signature": `t=${t},v1=${signature}` });
    await status(order.id, restaurant.token, "ACCEPTED");
    placed.set(order.id, performance.now());
    await status(order.id, restaurant.token, "READY");
  });

  while (!stop && delivered.size < count && performance.now() < deadline) await sleep(200);
  if (riderError) throw riderError;
  assert.equal(delivered.size, count, "Orders did not finish within 120 seconds");
  const { rows: [audit] } = await pool.query(
    `SELECT count(*)::int AS orders, count(DISTINCT order_id)::int AS distinct_orders
     FROM dispatch_offers WHERE status='ACCEPTED' AND order_id=ANY($1::uuid[])`, [[...placed.keys()]]);
  assert.equal(audit.orders, count);
  assert.equal(audit.distinct_orders, count);
  latencies.sort((a,b) => a-b);
  console.log(JSON.stringify({ riders: riderCount, rider_capacity: riderCapacity, orders: count, assigned: assigned.size, delivered: delivered.size,
    duplicate_assignments: audit.orders - audit.distinct_orders, seconds: +((performance.now()-started)/1000).toFixed(2),
    p95_dispatch_ms: Math.round(latencies[Math.ceil(latencies.length*0.95)-1]) }, null, 2));
} finally {
  stop = true;
  await riderWork;
  try {
    if (actors) {
      await removeRiderLocations(actors.riders.map(rider => rider.id));
      const customerIds = actors.customers.map(actor => actor.id);
      await pool.query("DELETE FROM payment_events WHERE order_id IN (SELECT id FROM orders WHERE customer_id=ANY($1::uuid[]))", [customerIds]);
      await pool.query("DELETE FROM orders WHERE customer_id=ANY($1::uuid[])", [customerIds]);
      await pool.query("DELETE FROM menu_items WHERE restaurant_id=ANY($1::uuid[])", [actors.restaurants.map(actor => actor.id)]);
      await pool.query("DELETE FROM actors WHERE id=ANY($1::uuid[])", [[...actors.riders, ...actors.restaurants, ...actors.customers].map(actor => actor.id)]);
    }
  } finally {
    await app.close();
    await pool.end();
  }
}
