// HTTP-only evaluator workload. No private datastore access or admin secrets.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const base = new URL(process.env.EVAL_BASE_URL ?? "http://127.0.0.1:3000");
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback.has(base.hostname)))
  throw new Error("EVAL_BASE_URL must be HTTPS or loopback HTTP");
if (base.username || base.password || base.search || base.hash || base.pathname !== "/")
  throw new Error("EVAL_BASE_URL must be an origin");
if (!loopback.has(base.hostname) && process.env.CONFIRM_EVAL_SMOKE !== "true")
  throw new Error("Set CONFIRM_EVAL_SMOKE=true only for your isolated evaluator deployment");
const positive = (name, fallback, max) => {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${name} must be 1..${max}`);
  return n;
};
const count = positive("REMOTE_ORDERS", 300, 500);
const riderCount = positive("REMOTE_RIDERS", 100, 150);
const rate = positive("REMOTE_RATE", 3, 25);
const near = { lat: 12.84, lng: 77.46 };
const secret = "whsec_aiopen_r2_test";
const assigned = new Map(), placed = new Map(), delivered = new Set(), latencies = [], active = new Map();
let stop = false, firstFailure, peak = 0, riderWork;
const started = performance.now();
const deadline = started + 120_000;
const fail = error => { firstFailure ??= error; stop = true; };
const checkTime = () => { if (performance.now() >= deadline) throw new Error("120-second deadline reached"); };

async function request(path, { method = "GET", token, body, headers = {} } = {}) {
  const response = await fetch(new URL(path, base), {
    method, headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000), redirect: "error",
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${raw.slice(0, 200)}`);
  return raw ? JSON.parse(raw) : undefined;
}
const status = (id, token, value) => request(`/api/orders/${id}/status`, { method: "POST", token, body: { status: value } });
const elapsed = () => +((performance.now() - started) / 1000).toFixed(2);

console.log(`Remote evaluator workload: ${count} orders, ${riderCount} riders, ${rate}/s at ${base.origin}`);
try {
  await request("/ready");
  const actors = await request("/api/eval/actors", { method: "POST",
    body: { riders: riderCount, restaurants: 10, customers: 20, near, rider_capacity: 2 } });
  const menus = await Promise.all(actors.restaurants.map(r => request(`/api/restaurants/${r.id}/menu`, { token: r.token })));

  async function riderLoop(rider, index) {
    await sleep((index % 20) * 35);
    let lastPing = -Infinity;
    while (!stop) {
      checkTime();
      if (performance.now() - lastPing >= 5000) {
        const delta = Math.sin(performance.now() / 10_000 + index) * 0.002;
        await request(`/api/riders/${rider.id}/location`, { method: "POST", token: rider.token,
          body: { lat: near.lat + delta, lng: near.lng + delta } });
        lastPing = performance.now();
      }
      const { offers } = await request(`/api/riders/${rider.id}/offers`, { token: rider.token });
      assert.ok(offers.length + (active.get(rider.id) ?? 0) <= rider.capacity, "Observed pending+active capacity violation");
      peak = Math.max(peak, offers.length + (active.get(rider.id) ?? 0));
      for (const offer of offers) {
        assert.ok(placed.has(offer.order_id), "An unrelated order was offered; run against an isolated evaluator deployment");
        assert.ok(!assigned.has(offer.order_id), "Duplicate order acceptance observed");
        const result = await request(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { method: "POST", token: rider.token });
        assert.equal(result.assigned_rider_id, rider.id);
        assert.ok(!assigned.has(offer.order_id), "Duplicate order acceptance observed");
        assigned.set(offer.order_id, rider.id);
        active.set(rider.id, (active.get(rider.id) ?? 0) + 1);
        assert.ok(active.get(rider.id) <= rider.capacity);
        latencies.push(performance.now() - placed.get(offer.order_id).readyAt);
      }
      await Promise.all(offers.map(async offer => {
        await status(offer.order_id, rider.token, "PICKED_UP");
        await sleep(100);
        await status(offer.order_id, rider.token, "DELIVERED");
        active.set(rider.id, active.get(rider.id) - 1);
        delivered.add(offer.order_id);
      }));
      if (delivered.size === count) return;
      await sleep(850);
    }
  }

  riderWork = Promise.allSettled(actors.riders.map((rider, index) => riderLoop(rider, index).catch(fail)));
  const productionStart = performance.now();
  const inflight = new Set();
  const create = async i => {
    const restaurant = actors.restaurants[i % actors.restaurants.length];
    const customer = actors.customers[i % actors.customers.length];
    const order = await request("/api/orders", { method: "POST", token: customer.token,
      headers: { "Idempotency-Key": randomUUID() },
      body: { restaurant_id: restaurant.id, delivery_location: { latitude: near.lat + 0.008, longitude: near.lng + 0.008 },
        items: [{ menu_item_id: menus[i % menus.length].items[0].id, quantity: 1 }] } });
    const payload = JSON.stringify({ id: randomUUID(), type: "payment.succeeded", data: { order_id: order.id, amount: order.total } });
    const t = Math.floor(Date.now() / 1000);
    const hmac = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
    await request("/api/payments/webhook", { method: "POST", body: payload, headers: { "X-Signature": `t=${t},v1=${hmac}` } });
    await status(order.id, restaurant.token, "ACCEPTED");
    placed.set(order.id, { customer, readyAt: performance.now() });
    await status(order.id, restaurant.token, "READY");
  };
  for (let i = 0; i < count && !stop; i++) {
    checkTime();
    const wait = productionStart + 1000 * i / rate - performance.now();
    if (wait > 0) await sleep(wait);
    while (inflight.size >= 12) await Promise.race(inflight);
    if (stop) break;
    const promise = create(i).catch(fail).finally(() => inflight.delete(promise));
    inflight.add(promise);
  }
  await Promise.all(inflight);
  while (!stop && delivered.size < count) {
    checkTime();
    await sleep(100);
  }
  if (firstFailure) throw firstFailure;
  stop = true;
  await riderWork;
  if (firstFailure) throw firstFailure;
  assert.equal(placed.size, count);
  assert.equal(assigned.size, count);
  assert.equal(delivered.size, count);
  const workSeconds = elapsed();
  // Independent final HTTP reads verify the persisted status and assigned rider.
  const entries = [...placed.entries()];
  for (let i = 0; i < entries.length; i += 20) {
    await Promise.all(entries.slice(i, i + 20).map(async ([id, { customer }]) => {
      const order = await request(`/api/orders/${id}`, { token: customer.token });
      assert.equal(order.status, "DELIVERED");
      assert.equal(order.assigned_rider_id, assigned.get(id));
    }));
  }
  latencies.sort((a, b) => a - b);
  console.log(JSON.stringify({ result: "passed", orders: count, riders: riderCount, delivered: delivered.size,
    assigned: assigned.size, observed_duplicate_assignments: 0, observed_capacity_violations: 0,
    observed_peak_capacity: peak, workload_seconds: workSeconds, audit_seconds: elapsed(),
    p95_ready_to_accept_ms: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]),
    audit: "final authenticated HTTP reads + client invariants; not historical SQL audit",
    retained_fixtures: true }, null, 2));
} finally {
  stop = true;
  await riderWork;
}
