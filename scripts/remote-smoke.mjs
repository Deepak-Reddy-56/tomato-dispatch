// One synthetic order against an explicitly selected isolated evaluation URL.
// No database access, private JWT secret, production payment credentials or deletion.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const base = new URL(process.env.EVAL_BASE_URL ?? "http://127.0.0.1:3000");
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback.has(base.hostname))) {
  throw new Error("EVAL_BASE_URL must be HTTPS or local HTTP");
}
if (base.username || base.password || base.search || base.hash || base.pathname !== "/") {
  throw new Error("EVAL_BASE_URL must be an origin without credentials, path or query");
}
if (!loopback.has(base.hostname) && process.env.CONFIRM_EVAL_SMOKE !== "true") {
  throw new Error("Set CONFIRM_EVAL_SMOKE=true only for your isolated evaluation deployment");
}
const secret = "whsec_aiopen_r2_test";

async function request(path, { method = "GET", token, body, headers = {}, expect = 200, timeoutMs = 15_000 } = {}) {
  const response = await fetch(new URL(path, base), {
    method, redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    headers: {
      accept: "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const raw = await response.text();
  assert.equal(response.status, expect, `${method} ${path}: ${response.status} ${raw.slice(0, 300)}`);
  return raw ? JSON.parse(raw) : undefined;
}

async function eventually(read, predicate, label, maxMs = 25_000) {
  const until = performance.now() + maxMs;
  while (performance.now() < until) {
    const result = await read();
    if (predicate(result)) return result;
    await sleep(350);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function openTracking(id, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  let response;
  try {
    response = await fetch(new URL(`/api/orders/${id}/track`, base), {
      headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
      signal: controller.signal, redirect: "error",
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  } catch (error) {
    clearTimeout(timer);
    controller.abort();
    throw error;
  }
  const events = [];
  let failure;
  const streaming = (async () => {
    try {
      let buffer = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r", "");
        let cutoff;
        while ((cutoff = buffer.indexOf("\n\n")) !== -1) {
          const event = buffer.slice(0, cutoff);
          buffer = buffer.slice(cutoff + 2);
          const data = event.split("\n").find(line => line.startsWith("data: "));
          if (data) events.push(JSON.parse(data.slice(6)));
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) failure = error;
    }
  })();
  return {
    async waitFor(predicate, description) {
      return eventually(async () => {
        if (failure) throw failure;
        return events.find(predicate);
      }, Boolean, description);
    },
    async close() {
      clearTimeout(timer);
      controller.abort();
      await streaming;
    },
  };
}

const started = performance.now();
console.log(`Checking ${base.origin} (cold-start allowance: 90 seconds)`);
await request("/health", { timeoutMs: 90_000 });
await request("/ready");
const openapi = await request("/docs/json");
for (const [method, path] of [
  ["post", "/api/orders"],
  ["post", "/api/orders/{id}/status"],
  ["get", "/api/orders/{id}"],
  ["get", "/api/orders/{id}/track"],
  ["post", "/api/riders/{id}/location"],
  ["get", "/api/riders/{id}/offers"],
  ["post", "/api/riders/{id}/offers/{offerId}/accept"],
  ["post", "/api/eval/actors"],
  ["post", "/api/payments/webhook"],
  ["post", "/api/support/ask"],
]) {
  assert.ok(openapi.paths[path]?.[method], `${method.toUpperCase()} ${path} missing from OpenAPI`);
}

const { riders: [rider], restaurants: [restaurant], customers: [customer, stranger] } =
  await request("/api/eval/actors", {
    method: "POST",
    body: { riders: 1, restaurants: 1, customers: 2, near: { lat: 12.805, lng: 77.585 }, rider_capacity: 2 },
  });
assert.equal(rider.capacity, 2);
const { items } = await request(`/api/restaurants/${restaurant.id}/menu`, { token: customer.token });
assert.ok(items.length);
const payload = { restaurant_id: restaurant.id, delivery_location: { latitude: 12.815, longitude: 77.59 },
  items: [{ menu_item_id: items[0].id, quantity: 1 }] };
const orderRequest = { method: "POST", token: customer.token, body: payload, headers: { "Idempotency-Key": randomUUID() }, expect: 201 };
const order = await request("/api/orders", orderRequest);
assert.equal((await request("/api/orders", orderRequest)).id, order.id, "Idempotent order creation");
await request(`/api/orders/${order.id}`, { token: stranger.token, expect: 403 });
const orderStatus = (value, actor, expect = 200) =>
  request(`/api/orders/${order.id}/status`, { method: "POST", token: actor.token, body: { status: value }, expect });
await orderStatus("ACCEPTED", restaurant, 409);

const paymentBody = JSON.stringify({ id: randomUUID(), type: "payment.succeeded", data: { order_id: order.id, amount: order.total } });
const t = Math.floor(Date.now() / 1000);
const digest = createHmac("sha256", secret).update(`${t}.${paymentBody}`).digest("hex");
const payment = { method: "POST", body: paymentBody, headers: { "X-Signature": `t=${t},v1=${digest}` } };
await request("/api/payments/webhook", { ...payment, headers: { "X-Signature": `t=${t},v1=${"0".repeat(64)}` }, expect: 401 });
assert.equal((await request("/api/payments/webhook", payment)).duplicate, false);
assert.equal((await request("/api/payments/webhook", payment)).duplicate, true);

await orderStatus("ACCEPTED", restaurant);
const tracking = await openTracking(order.id, customer.token);
try {
  await tracking.waitFor(event => event.status === "ACCEPTED", "first SSE snapshot");
  const ping = (lat, lng) => request(`/api/riders/${rider.id}/location`, {
    method: "POST", token: rider.token, body: { lat, lng }, expect: 204,
  });
  await ping(12.805, 77.585);
  const readyAt = performance.now();
  await orderStatus("READY", restaurant);
  const found = await eventually(async () => (await request(`/api/riders/${rider.id}/offers`, {
    token: rider.token,
  })).offers.find(offer => offer.order_id === order.id), Boolean, "rider offer");
  const accepted = await request(`/api/riders/${rider.id}/offers/${found.offer_id}/accept`, {
    method: "POST", token: rider.token,
  });
  assert.equal(accepted.assigned_rider_id, rider.id);
  const dispatchMs = Math.round(performance.now() - readyAt);
  const assigned = await tracking.waitFor(event => event.assigned_rider_id === rider.id && Number.isFinite(event.eta_minutes), "assigned SSE ETA");
  await ping(12.808, 77.588);
  await tracking.waitFor(event => event.rider_location && Math.abs(event.rider_location.latitude - 12.808) < 0.0001, "new live location");
  const support = await request("/api/support/ask", { method: "POST", token: customer.token,
    body: { order_id: order.id, question: "Where is my order?" },
  });
  assert.equal(support.status, "READY");
  assert.equal(support.order_id, order.id);
  assert.equal(support.tool, "get_order_status");
  await orderStatus("PICKED_UP", rider);
  await tracking.waitFor(event => event.status === "PICKED_UP", "pickup event");
  await orderStatus("DELIVERED", rider);
  await tracking.waitFor(event => event.status === "DELIVERED", "delivered event");
  assert.equal((await request(`/api/orders/${order.id}`, { token: customer.token })).status, "DELIVERED");
  console.log(JSON.stringify({
    result: "passed", base_url: base.origin, order_id: order.id,
    dispatch_ms: dispatchMs, eta_minutes: assigned.eta_minutes,
    support_mode: support.mode, support_tool: support.tool,
    elapsed_ms: Math.round(performance.now() - started),
    retained_fixture: true,
  }, null, 2));
} finally {
  await tracking.close();
}
