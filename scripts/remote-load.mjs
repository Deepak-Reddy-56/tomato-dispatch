// HTTP-only evaluator workload. No private datastore access or admin secrets.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

import { parseRemoteConfig } from "./benchmark/remote-config.mjs";
import { RequestMetrics, summarize } from "./benchmark/metrics.mjs";

const { base, count, riderCount, rate, deadlineSeconds, runId, near } = parseRemoteConfig();
const requestMetrics = new RequestMetrics();
const arrivalLag = [];
const secret = "whsec_aiopen_r2_test";
const assigned = new Map(), placed = new Map(), delivered = new Set(), latencies = [], active = new Map();
let stop = false, firstFailure, peak = 0, riderWork;
const started = performance.now();
const deadline = started + deadlineSeconds * 1000;
const fail = error => { firstFailure ??= error; stop = true; };
const checkTime = () => { if (performance.now() >= deadline) throw new Error(`${deadlineSeconds}-second deadline reached`); };

async function request(path, { method = "GET", token, body, headers = {} } = {}) {
  // Group by endpoint template rather than by actor/order UUID; bound
  // high-frequency timing samples using the same reservoir as local benchmarks.
  const operation = `${method} ${path.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, ":id")}`;
  return requestMetrics.time(operation, async () => {
    const response = await fetch(new URL(path, base), {
      method, headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000), redirect: "error",
    });
    const raw = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${raw.slice(0, 200)}`);
    return raw ? JSON.parse(raw) : undefined;
  });
}
const status = (id, token, value) => request(`/api/orders/${id}/status`, { method: "POST", token, body: { status: value } });
const elapsed = () => +((performance.now() - started) / 1000).toFixed(2);

console.log(`Remote evaluator workload: ${count} orders, ${riderCount} riders, ${rate}/s at ${base.origin}`);
console.log(`Run ID: ${runId} | deadline: ${deadlineSeconds}s | near: ${near.lat}, ${near.lng}`);
const progress = setInterval(() => {
  console.log(`[${elapsed()}s] READY submitted ${placed.size}/${count}; accepted ${assigned.size}; delivered ${delivered.size}`);
}, 30_000);
progress.unref();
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
      headers: { "Idempotency-Key": `remote-${runId}-${i}` },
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
    arrivalLag.push(Math.max(0, performance.now() - (productionStart + 1000 * i / rate)));
    const promise = create(i).catch(fail).finally(() => inflight.delete(promise));
    inflight.add(promise);
  }
  await Promise.all(inflight);
  const producerSeconds = (performance.now() - productionStart) / 1000;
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
  clearInterval(progress);
  console.log(`Workload finished in ${workSeconds}s; verifying ${count} final orders via HTTPS...`);
  // Independent final HTTP reads verify the persisted status and assigned rider.
  const entries = [...placed.entries()];
  for (let i = 0; i < entries.length; i += 20) {
    await Promise.all(entries.slice(i, i + 20).map(async ([id, { customer }]) => {
      const order = await request(`/api/orders/${id}`, { token: customer.token });
      assert.equal(order.status, "DELIVERED");
      assert.equal(order.assigned_rider_id, assigned.get(id));
    }));
  }
  const dispatch = summarize(latencies), lag = summarize(arrivalLag);
  const achievedRate = count / Math.max(0.001, producerSeconds);
  console.log(JSON.stringify({ result: "passed", run_id: runId, orders: count, riders: riderCount, delivered: delivered.size,
    assigned: assigned.size, observed_duplicate_assignments: 0, observed_capacity_violations: 0,
    observed_peak_capacity: peak, workload_seconds: workSeconds, audit_seconds: elapsed(),
    p95_ready_to_accept_ms: Math.round(dispatch.p95),
    client_ready_to_accept_ms: dispatch,
    target_arrival_rate: rate, achieved_producer_rate: +achievedRate.toFixed(2),
    target_arrival_rate_met: achievedRate >= rate * 0.95 && lag.p95 <= 1000,
    arrival_schedule_lag_ms: lag,
    completed_orders_per_second: +(count / workSeconds).toFixed(2),
    requests: requestMetrics.report(),
    audit: "final authenticated HTTP reads + client invariants; not historical SQL audit",
    retained_fixtures: true }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ result: "failed", run_id: runId, elapsed_seconds: elapsed(),
    ready_submitted: placed.size, assigned: assigned.size, delivered: delivered.size,
    requests: requestMetrics.report(), retained_fixtures: true }, null, 2));
  throw error;
} finally {
  clearInterval(progress);
  stop = true;
  await riderWork;
}
