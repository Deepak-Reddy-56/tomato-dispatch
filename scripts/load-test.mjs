import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { env } from "../src/config/env.js";

const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const databaseHost = new URL(env.DATABASE_URL).hostname;
const redisHost = new URL(env.REDIS_URL).hostname;
if (!localHosts.has(databaseHost) || !localHosts.has(redisHost)) {
  throw new Error("Load tests are restricted to loopback PostgreSQL and Redis");
}

function readPositiveInteger(name, fallback, maximum) {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  }
  return value;
}

const requestCount = readPositiveInteger("LOAD_TEST_REQUESTS", 5_000, 100_000);
const concurrency = readPositiveInteger(
  "LOAD_TEST_CONCURRENCY",
  20,
  200,
);
if (concurrency > requestCount) {
  throw new Error("LOAD_TEST_CONCURRENCY cannot exceed LOAD_TEST_REQUESTS");
}

const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");

const customerId = randomUUID();
const restaurantId = randomUUID();
const menuItemId = randomUUID();
let app;
let successfulRequests = 0;
let failedRequests = 0;
let nextRequest = 0;
const latenciesMs = [];
const statusCounts = new Map();
const errorSamples = [];

try {
  await pool.query(
    `INSERT INTO actors (id, role)
     VALUES ($1, 'customer'), ($2, 'restaurant')`,
    [customerId, restaurantId],
  );
  await pool.query(
    `INSERT INTO menu_items (id, restaurant_id, name, price_cents)
     VALUES ($1, $2, 'Local load-test item', 325)`,
    [menuItemId, restaurantId],
  );

  app = await buildApp({ logger: false });
  const token = app.jwt.sign({ sub: customerId, role: "customer" });
  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  const payload = JSON.stringify({
    restaurant_id: restaurantId,
    delivery_location: { latitude: 40.72, longitude: -74.01 },
    items: [{ menu_item_id: menuItemId, quantity: 1 }],
  });

  async function sendOrders() {
    while (true) {
      const requestNumber = nextRequest;
      nextRequest += 1;
      if (requestNumber >= requestCount) {
        return;
      }

      const startedAt = performance.now();
      try {
        const response = await fetch(`${baseUrl}/api/orders`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "idempotency-key": randomUUID(),
          },
          body: payload,
        });
        const body = await response.json();
        statusCounts.set(
          response.status,
          (statusCounts.get(response.status) ?? 0) + 1,
        );
        if (response.status === 201 && typeof body.id === "string") {
          successfulRequests += 1;
        } else {
          failedRequests += 1;
          if (errorSamples.length < 5) {
            errorSamples.push(`HTTP ${response.status}`);
          }
        }
      } catch (error) {
        failedRequests += 1;
        if (errorSamples.length < 5) {
          errorSamples.push(
            error instanceof Error ? error.name : "Unknown request error",
          );
        }
      } finally {
        latenciesMs.push(performance.now() - startedAt);
      }
    }
  }

  const testStartedAt = performance.now();
  await Promise.all(
    Array.from(
      { length: concurrency },
      () => sendOrders(),
    ),
  );
  const durationSeconds = (performance.now() - testStartedAt) / 1_000;
  latenciesMs.sort((left, right) => left - right);

  const percentile = (fraction) => {
    if (latenciesMs.length === 0) {
      return null;
    }
    return Number(
      latenciesMs[Math.ceil(fraction * latenciesMs.length) - 1].toFixed(2),
    );
  };
  const requestsPerSecond = Number(
    (successfulRequests / durationSeconds).toFixed(2),
  );

  console.log(
    JSON.stringify(
      {
        test: "order creation API",
        model: "closed-loop concurrent requests",
        requests: requestCount,
        concurrency,
        duration_seconds: Number(durationSeconds.toFixed(2)),
        successful_requests: successfulRequests,
        failed_requests: failedRequests,
        requests_per_second: requestsPerSecond,
        daily_average_target_rps: Number((50_000 / 86_400).toFixed(3)),
        throughput_headroom_vs_daily_average: Number(
          (requestsPerSecond / (50_000 / 86_400)).toFixed(1),
        ),
        latency_ms: {
          p50: percentile(0.5),
          p95: percentile(0.95),
          p99: percentile(0.99),
          max: latenciesMs.length
            ? Number(latenciesMs[latenciesMs.length - 1].toFixed(2))
            : null,
        },
        status_counts: Object.fromEntries(statusCounts),
        error_samples: errorSamples,
      },
      null,
      2,
    ),
  );
  if (failedRequests > 0) {
    process.exitCode = 1;
  }
} finally {
  try {
    if (app) {
      await app.close();
    }
  } finally {
    try {
      await pool.query("DELETE FROM orders WHERE customer_id = $1", [
        customerId,
      ]);
      await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
      await pool.query(
        "DELETE FROM actors WHERE id = ANY($1::uuid[])",
        [[customerId, restaurantId]],
      );
    } finally {
      await pool.end();
    }
  }
}
