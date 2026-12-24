import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID, createHmac } from "node:crypto";
import { once } from "node:events";
import { access, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { env } from "../src/config/env.js";
import { AVERAGE_ORDERS_PER_SECOND, readConfig, requireLocalDatastores } from "./benchmark/config.mjs";
import { RequestMetrics, summarize } from "./benchmark/metrics.mjs";
import { auditOrders, cleanup, datastoreReport, datastoreSnapshot } from "./benchmark/audit.mjs";

requireLocalDatastores(env);
const config = readConfig();
if (config.reportPath) {
  try {
    await access(config.reportPath);
    throw new Error("BENCH_REPORT already exists; choose a new filename");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await access(dirname(config.reportPath), constants.W_OK);
}
const { pool } = await import("../src/config/database.js");
const { redisClient: redis } = await import("../src/config/redis.js");
const controller = new AbortController();
const signal = controller.signal;
const requestMetrics = new RequestMetrics();
const scheduledLag = [];
const readyTimes = new Map();
const createdTimes = new Map();
const assigned = new Map();
const delivered = new Set();
const dispatchTimes = [];
const deliveryTimes = [];
let actors;
let base;
let child;
let childExit;
let stoppedStats;
let background = [];
let failure;
let started;
let before;
let watchdog;
let progress;
let completedReport;
const round = value => Number(value.toFixed(2));

function fail(error) {
  failure ??= error;
  controller.abort(error);
}
process.once("SIGINT", () => fail(new Error("Interrupted by user")));
process.once("SIGTERM", () => fail(new Error("Terminated by user")));
const wait = ms => sleep(Math.max(0, ms), undefined, { signal });

function childMessage(type, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    function clear() {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("exit", onExit);
      child.off("error", onError);
    }
    const onMessage = message => {
      if (message?.type === type) { clear(); resolve(message); }
    };
    const onExit = code => { clear(); reject(new Error(`API process exited (${code}) waiting for ${type}`)); };
    const onError = error => { clear(); reject(error); };
    const timer = setTimeout(() => { clear(); reject(new Error(`API timed out waiting for ${type}`)); }, timeoutMs);
    child.on("message", onMessage);
    child.on("exit", onExit);
    child.on("error", onError);
  });
}

async function stopServer() {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (child.connected) {
    try {
      const stopped = childMessage("stopped");
      child.send({ type: "stop" });
      stoppedStats = (await stopped).stats;
    } catch (error) {
      failure ??= error;
      child.kill();
    }
  } else child.kill();
  await childExit;
}

// The hook issues one-hour tokens. Long, isolated benchmarks renew only their
// own fixture actors locally using the configured test-only secret, never a
// new production auth endpoint.
function token(actor, role) {
  if (actor.benchmarkToken && actor.refreshAt > Date.now()) return actor.benchmarkToken;
  const iat = Math.floor(Date.now() / 1000);
  const head = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ sub: actor.id, role, iat, exp: iat + 3600 })).toString("base64url");
  const signature = createHmac("sha256", env.JWT_SECRET).update(`${head}.${body}`).digest("base64url");
  actor.refreshAt = Date.now() + 45 * 60_000;
  actor.benchmarkToken = `${head}.${body}.${signature}`;
  return actor.benchmarkToken;
}

function request(operation, path, method = "GET", bearer, body, extra = {}) {
  signal.throwIfAborted();
  return requestMetrics.time(operation, async () => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      // Allow already-issued requests to settle before cleaning fixture rows.
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${operation}: HTTP ${response.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : undefined;
  });
}
const status = (id, actor, role, value) =>
  request(value.toLowerCase(), `/api/orders/${id}/status`, "POST", token(actor, role), { status: value });

function runBackground(fn) {
  const work = fn().catch(error => { if (!signal.aborted) fail(error); });
  background.push(work);
}

async function pingRider(rider, index) {
  await wait(index % 100 * 50);
  while (!signal.aborted) {
    const offset = Math.sin(Date.now() / 10_000 + index) * 0.006;
    await request("rider_ping", `/api/riders/${rider.id}/location`, "POST", token(rider, "rider"),
      { lat: 12.97 + offset, lng: 77.59 + offset });
    await wait(5000);
  }
}

async function riderLoop(rider, index) {
  await wait(index % 20 * 20);
  while (!signal.aborted) {
    const { offers } = await request("list_offers", `/api/riders/${rider.id}/offers`, "GET", token(rider, "rider"));
    assert.ok(offers.length <= rider.capacity, "Pending capacity exceeded");
    for (const offer of offers) {
      assert.ok(readyTimes.has(offer.order_id), "Unexpected order; use an isolated benchmark database");
      const accepted = await request("accept_offer", `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, "POST", token(rider, "rider"));
      assert.equal(accepted.assigned_rider_id, rider.id);
      assert.ok(!assigned.has(offer.order_id), "Duplicate order assignment");
      assigned.set(offer.order_id, rider.id);
      dispatchTimes.push(performance.now() - readyTimes.get(offer.order_id));
    }
    const results = await Promise.allSettled(offers.map(async offer => {
      await status(offer.order_id, rider, "rider", "PICKED_UP");
      await wait(config.deliveryMs);
      await status(offer.order_id, rider, "rider", "DELIVERED");
      delivered.add(offer.order_id);
      deliveryTimes.push(performance.now() - createdTimes.get(offer.order_id));
    }));
    const rejected = results.find(result => result.status === "rejected");
    if (rejected) throw rejected.reason;
    await wait(400);
  }
}

// Schedule against an absolute arrival clock; slow clients do not silently
// lower the requested rate. Scheduling lag exposes generator/backpressure.
async function produce(menus) {
  let next = 0;
  const workers = Array.from({ length: Math.min(config.concurrency, config.orders) }, async () => {
    try {
      while (!signal.aborted && next < config.orders) {
        const i = next++;
        const due = config.rate === null ? performance.now() : started + i * 1000 / config.rate;
        await wait(due - performance.now());
        if (config.rate !== null) scheduledLag.push(Math.max(0, performance.now() - due));
        const restaurant = actors.restaurants[i % actors.restaurants.length];
        const customer = actors.customers[i % actors.customers.length];
        const createdAt = performance.now();
        const order = await request("create_order", "/api/orders", "POST", token(customer, "customer"), {
          restaurant_id: restaurant.id, delivery_location: { latitude: 12.98, longitude: 77.60 },
          items: [{ menu_item_id: menus[i % menus.length].items[0].id, quantity: 1 }],
        }, { "Idempotency-Key": randomUUID() });
        createdTimes.set(order.id, createdAt);
        if (config.mode === "creation") continue;
        const body = JSON.stringify({ id: randomUUID(), type: "payment.succeeded", data: { order_id: order.id, amount: order.total } });
        const t = Math.floor(Date.now() / 1000);
        const signature = createHmac("sha256", env.WEBHOOK_SECRET).update(`${t}.${body}`).digest("hex");
        await request("payment", "/api/payments/webhook", "POST", undefined, body, { "X-Signature": `t=${t},v1=${signature}` });
        await status(order.id, restaurant, "restaurant", "ACCEPTED");
        readyTimes.set(order.id, performance.now());
        await status(order.id, restaurant, "restaurant", "READY");
      }
    } catch (error) { if (!signal.aborted) fail(error); }
  });
  await Promise.allSettled(workers);
}

try {
  redis.on("error", error => fail(error));
  await redis.connect();
  child = fork(fileURLToPath(new URL("./benchmark/server.mjs", import.meta.url)), {
    execArgv: ["--import", "tsx"], stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: { ...process.env },
  });
  childExit = once(child, "exit");
  child.on("error", fail);
  child.on("exit", code => { if (!signal.aborted) fail(new Error(`API process exited unexpectedly: ${code}`)); });
  base = (await childMessage("ready")).base;
  actors = await request("seed", "/api/eval/actors", "POST", undefined, {
    riders: config.riders, restaurants: 10, customers: 50,
    near: { lat: 12.97, lng: 77.59 }, rider_capacity: 2,
  });
  const menus = await Promise.all(actors.restaurants.map(restaurant =>
    request("menu", `/api/restaurants/${restaurant.id}/menu`, "GET", token(restaurant, "restaurant"))));
  before = await datastoreSnapshot(pool, redis);
  started = performance.now();
  watchdog = setTimeout(() => fail(new Error("Benchmark deadline exceeded")), config.timeoutSeconds * 1000);
  progress = setInterval(() => console.error(`[benchmark] created=${createdTimes.size}/${config.orders} ready=${readyTimes.size} assigned=${assigned.size} delivered=${delivered.size}`), 10_000);
  console.error(`[benchmark] ${config.mode} / ${config.orders} orders / ${config.rate === null ? "burst" : round(config.rate) + " orders/s"}`);
  for (const [index, rider] of actors.riders.entries()) {
    runBackground(() => pingRider(rider, index));
    runBackground(() => riderLoop(rider, index));
  }
  await produce(menus);
  const producerSeconds = (performance.now() - started) / 1000;
  if (config.mode === "dispatch") {
    const drainBy = performance.now() + config.drainSeconds * 1000;
    while (!signal.aborted && delivered.size < config.orders && performance.now() < drainBy) await wait(100);
  }
  if (failure) throw failure;
  const elapsed = (performance.now() - started) / 1000;
  assert.equal(createdTimes.size, config.orders, "Orders not created before deadline");
  if (config.mode === "dispatch") assert.equal(delivered.size, config.orders, "Orders did not finish within drain time");
  // Stop load generation before inspection; API worker remains available for
  // final metrics. No benchmark-created order should remain in flight.
  controller.abort();
  await Promise.allSettled(background);
  const after = await datastoreSnapshot(pool, redis);
  const audit = await auditOrders(pool, actors.customers.map(actor => actor.id), config.mode);
  assert.equal(audit.orders, config.orders);
  if (config.mode === "dispatch") {
    for (const key of ["paid", "assigned", "delivered", "accepted_offers"]) assert.equal(audit[key], config.orders, key);
    for (const key of ["duplicate_assignments", "rider_mismatches", "capacity_violations"]) assert.equal(audit[key], 0, key);
  }
  await stopServer();
  if (failure) throw failure;
  assert.equal(stoppedStats.worker_errors, 0, "Dispatch worker errors");
  const successful = config.mode === "dispatch" ? delivered.size : createdTimes.size;
  const arrivalLag = summarize(scheduledLag);
  const targetMet = config.rate === null ? null :
    config.orders / producerSeconds >= config.rate * 0.95 && arrivalLag.p95 <= 1000;
  completedReport = {
    result: "passed", mode: config.mode, profile: config.profile, orders: config.orders, riders: config.riders,
    requested_orders_per_second: config.rate, average_target_orders_per_second: round(AVERAGE_ORDERS_PER_SECOND),
    scheduled_arrival_seconds: config.duration, simulated_delivery_ms: config.deliveryMs,
    elapsed_seconds: round(elapsed), producer_seconds: round(producerSeconds),
    producer_orders_per_second: round(config.orders / producerSeconds), target_arrival_rate_met: targetMet,
    completed_orders_per_second: round(successful / elapsed), headroom_vs_average: round(successful / elapsed / AVERAGE_ORDERS_PER_SECOND),
    arrival_schedule_lag_ms: arrivalLag, ready_to_accept_client_ms: summarize(dispatchTimes),
    order_to_delivered_ms: summarize(deliveryTimes), requests: requestMetrics.report(), audit,
    api_process: stoppedStats, datastores: datastoreReport(before, after),
  };
} catch (error) {
  fail(error);
} finally {
  clearTimeout(watchdog);
  clearInterval(progress);
  controller.abort();
  await Promise.allSettled(background);
  try {
    await stopServer();
    if (actors) await cleanup(pool, redis, actors);
  } catch (error) { failure ??= error; }
  finally {
    if (redis.isOpen) await redis.quit();
    await pool.end();
  }
}
if (failure) {
  console.error("[benchmark FAILED]", failure);
  console.error(JSON.stringify({ result: "failed", requested: config.orders, created: createdTimes.size,
    ready: readyTimes.size, assigned: assigned.size, delivered: delivered.size, requests: requestMetrics.report() }, null, 2));
  process.exitCode = 1;
} else {
  const json = JSON.stringify(completedReport, null, 2);
  console.log(json);
  if (config.reportPath) await writeFile(config.reportPath, json + "\n", { flag: "wx" });
}
