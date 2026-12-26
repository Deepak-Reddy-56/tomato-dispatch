// Destructive fault injection for the disposable local/CI project only.
// Never point this script at the deployed evaluation VM or real customers.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHmac, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const execute = promisify(execFile);
const base = new URL(process.env.EVAL_BASE_URL ?? "https://localhost");
// The CI runner publishes 443 on a free loopback port instead of occupying
// host port 443. Keep the destructive test locked to the exact configured
// localhost HTTPS origin (including that port), never an arbitrary host.
const expectedOrigin = "https://localhost" + (process.env.EVAL_HTTPS_ORIGIN_SUFFIX ?? "");
if (base.protocol !== "https:" || base.hostname !== "localhost" ||
    base.origin !== expectedOrigin || base.href !== expectedOrigin + "/" ||
    process.env.EVAL_DOMAIN !== "localhost" || process.env.CONFIRM_RECOVERY_TEST !== "true") {
  throw new Error("Recovery tests require CONFIRM_RECOVERY_TEST=true and the disposable localhost tomato-ci stack");
}
const secret = "whsec_aiopen_r2_test";
const compose = (...args) => execute("docker", ["compose", "-f", "compose.azure.yaml", "-p", "tomato-ci", ...args],
  { timeout: 120_000, maxBuffer: 2_000_000 });
const checks = [];
const passed = (name) => { checks.push(name); console.log(`PASS: ${name}`); };
const started = performance.now();

async function request(path, { method = "GET", token, body, headers = {}, expect = 200 } = {}) {
  const res = await fetch(new URL(path, base), {
    method, redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const raw = await res.text();
  assert.equal(res.status, expect, `${method} ${path}: ${res.status} ${raw.slice(0, 200)}`);
  return raw ? JSON.parse(raw) : undefined;
}
async function eventually(read, predicate, label, timeoutMs = 35_000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const result = await read();
    if (predicate(result)) return result;
    await sleep(300);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function waitReady(expected = 200) {
  await eventually(async () => {
    try {
      const reply = await fetch(new URL("/ready", base), { signal: AbortSignal.timeout(6000), redirect: "error" });
      await reply.body?.cancel();
      return reply.status;
    } catch { return 0; }
  }, value => value === expected, `readiness HTTP ${expected}`, 60_000);
}
const seed = (near, riders, restaurants = 1, customers = 1) =>
  request("/api/eval/actors", { method: "POST", body: { riders, restaurants, customers, near, rider_capacity: 2 } });
const getOrder = (fixture) => request(`/api/orders/${fixture.id}`, { token: fixture.customer.token });
const status = (fixture, actor, value) => request(`/api/orders/${fixture.id}/status`,
  { method: "POST", token: actor.token, body: { status: value } });
const listOffers = (rider) => request(`/api/riders/${rider.id}/offers`, { token: rider.token });
const ping = (rider, near) => request(`/api/riders/${rider.id}/location`,
  { method: "POST", token: rider.token, body: near, expect: 204 });
const accept = (rider, offer, expect = 200) => request(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
  { method: "POST", token: rider.token, expect });
const tracking = (fixture) => request(`/api/orders/${fixture.id}/tracking`, { token: fixture.customer.token });

async function createReady(actors, near) {
  const [restaurant] = actors.restaurants, [customer] = actors.customers;
  const { items } = await request(`/api/restaurants/${restaurant.id}/menu`, { token: customer.token });
  const creation = {
    method: "POST", token: customer.token, expect: 201, headers: { "Idempotency-Key": randomUUID() },
    body: { restaurant_id: restaurant.id, delivery_location: { latitude: near.lat + 0.005, longitude: near.lng + 0.005 },
      items: [{ menu_item_id: items[0].id, quantity: 1 }] },
  };
  const order = await request("/api/orders", creation);
  const body = JSON.stringify({ id: randomUUID(), type: "payment.succeeded", data: { order_id: order.id, amount: order.total } });
  const t = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const payment = { method: "POST", body, headers: { "X-Signature": `t=${t},v1=${signature}` } };
  assert.equal((await request("/api/payments/webhook", payment)).duplicate, false);
  const fixture = { id: order.id, customer, restaurant, creation, payment };
  await status(fixture, restaurant, "ACCEPTED");
  await status(fixture, restaurant, "READY");
  return fixture;
}
async function findOffer(fixture, riders) {
  return eventually(async () => {
    for (const rider of riders) {
      const offer = (await listOffers(rider)).offers.find(o => o.order_id === fixture.id);
      if (offer) return { rider, offer };
    }
    return null;
  }, Boolean, "pending offer");
}
async function sseSnapshot(fixture, { afterFirst, predicate = () => true } = {}) {
  const res = await fetch(new URL(`/api/orders/${fixture.id}/track`, base), {
    headers: { authorization: `Bearer ${fixture.customer.token}`, accept: "text/event-stream" },
    signal: AbortSignal.timeout(10_000), redirect: "error",
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let buffer = "", first = true;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error("SSE closed before snapshot");
      buffer += decoder.decode(value, { stream: true }).replaceAll("\r", "");
      const end = buffer.indexOf("\n\n");
      if (end === -1) continue;
      const data = buffer.slice(0, end).split("\n").find(line => line.startsWith("data: "));
      buffer = buffer.slice(end + 2);
      if (data) {
        const snapshot = JSON.parse(data.slice(6));
        if (first && afterFirst) {
          first = false;
          await afterFirst();
          continue;
        }
        if (predicate(snapshot)) return snapshot;
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

await waitReady();
const nearA = { lat: 25.2, lng: 35.2 }, nearB = { lat: 24.4, lng: 35.4 };
const actorsA = await seed(nearA, 2);
const actorsB = await seed(nearB, 0);
const pending = await createReady(actorsA, nearA);
const queued = await createReady(actorsB, nearB);
const initial = await findOffer(pending, actorsA.riders);
assert.equal((await sseSnapshot(pending)).status, "READY");
assert.equal((await getOrder(queued)).assigned_rider_id, null);

// SIGKILL the API and worker together. Keep the API stopped until the actual
// wall-clock offer expiry, leaving the READY outbox and offer in PostgreSQL.
await compose("kill", "-s", "SIGKILL", "api");
await compose("stop", "-t", "0", "api");
assert.ok(!(await compose("ps", "--status", "running", "--services")).stdout.split(/\s+/).includes("api"));
const untilExpiry = Math.max(0, Date.parse(initial.offer.expires_at) - Date.now() + 500);
assert.ok(untilExpiry < 35_000, "Offer TTL unexpectedly exceeds thirty seconds");
await sleep(untilExpiry);
await compose("up", "-d", "--no-deps", "--wait", "--wait-timeout", "60", "api");
await waitReady();
assert.equal((await request("/api/orders", pending.creation)).id, pending.id);
assert.equal((await request("/api/payments/webhook", pending.payment)).duplicate, true);
assert.equal((await getOrder(queued)).status, "READY");
passed("API crash retained order, idempotency, payment and READY outbox");

await Promise.all(actorsA.riders.map(rider => ping(rider, nearA)));
await accept(initial.rider, initial.offer, 409);
const replacement = await findOffer(pending, actorsA.riders.filter(r => r.id !== initial.rider.id));
assert.notEqual(replacement.offer.offer_id, initial.offer.offer_id);
assert.equal((await accept(replacement.rider, replacement.offer)).assigned_rider_id, replacement.rider.id);
assert.equal((await accept(replacement.rider, replacement.offer)).assigned_rider_id, replacement.rider.id);
assert.equal((await sseSnapshot(pending)).assigned_rider_id, replacement.rider.id);
const { riders: [riderB] } = await seed(nearB, 1, 0, 0);
const next = await findOffer(queued, [riderB]);
assert.equal((await accept(next.rider, next.offer)).assigned_rider_id, riderB.id);
await status(queued, riderB, "PICKED_UP");
await status(queued, riderB, "DELIVERED");
passed("Expired offer rejected; different rider accepted once; queued order dispatched after restart");

const apiId = (await compose("ps", "-q", "api")).stdout.trim();
const restartCount = async () => (await execute("docker", ["inspect", "--format", "{{.RestartCount}}", apiId],
  { timeout: 10_000 })).stdout.trim();
const baselineRestarts = await restartCount();
const rider = replacement.rider;

// Redis is deliberately stopped, not flushed; no state mutation should claim
// success without its dependency. Durable order status can still advance.
await compose("stop", "redis");
await waitReady(503);
assert.equal((await request("/health")).status, "ok");
const unavailable = await tracking(pending);
assert.equal(unavailable.status, "READY");
assert.equal(unavailable.assigned_rider_id, rider.id);
assert.equal(unavailable.rider_location, null);
assert.equal(unavailable.eta_minutes, null);
await status(pending, rider, "PICKED_UP");
assert.equal((await getOrder(pending)).status, "PICKED_UP");
await compose("up", "-d", "--no-deps", "--wait", "--wait-timeout", "60", "redis");
await waitReady();
await ping(rider, nearA);
const restored = await sseSnapshot(pending);
assert.equal(restored.status, "PICKED_UP");
assert.equal(restored.assigned_rider_id, rider.id);
assert.ok(restored.rider_location && Number.isFinite(restored.eta_minutes));
// Confirm Pub/Sub resumes on an already open stream, before its 15s fallback.
const shifted = { lat: nearA.lat + 0.001, lng: nearA.lng + 0.001 };
const live = await sseSnapshot(pending, {
  afterFirst: () => ping(rider, shifted),
  predicate: event => event.rider_location && Math.abs(event.rider_location.latitude - shifted.lat) < 0.0001,
});
assert.equal(live.status, "PICKED_UP");
passed("Redis outage exposed not-ready, preserved durable status, and recovered location/SSE");

// Stop PostgreSQL after all current requests finish. Idle pool disconnects
// must not take down the API process; readiness must degrade and recover.
await compose("stop", "postgres");
await waitReady(503);
assert.equal((await request("/health")).status, "ok");
await compose("up", "-d", "--no-deps", "--wait", "--wait-timeout", "60", "postgres");
await waitReady();
assert.equal((await restartCount()), baselineRestarts, "API restarted during dependency outage");
const persisted = await getOrder(pending);
assert.equal(persisted.status, "PICKED_UP");
assert.equal(persisted.assigned_rider_id, rider.id);
passed("PostgreSQL outage degraded readiness and recovered without API restart or lost assignment");

// Test real sixty-second online expiry rather than manually editing TTLs.
await ping(rider, nearA);
await sleep(61_000);
const stale = await tracking(pending);
assert.equal(stale.assigned_rider_id, rider.id);
assert.equal(stale.rider_location, null);
assert.equal(stale.eta_minutes, null);
assert.equal(stale.eta_status, "stale_rider_location");
await ping(rider, nearA);
assert.ok(Number.isFinite((await sseSnapshot(pending)).eta_minutes));
await status(pending, rider, "DELIVERED");
assert.equal((await getOrder(pending)).status, "DELIVERED");
assert.equal((await getOrder(queued)).status, "DELIVERED");
passed("Rider silently went offline after 60s; fresh ping restored tracking; both orders delivered");

console.log(JSON.stringify({ result: "passed", checks, orders_delivered: 2, elapsed_seconds: +(performance.now()/1000-started/1000).toFixed(2) }, null, 2));
