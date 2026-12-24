import assert from "node:assert/strict";
import { it } from "node:test";
import { readConfig, requireLocalDatastores, AVERAGE_ORDERS_PER_SECOND } from "../scripts/benchmark/config.mjs";
import { summarize, Reservoir, RequestMetrics, parseRedisInfo, delta } from "../scripts/benchmark/metrics.mjs";

it("sets target rates from the eight-hour workload and supports a bounded burst", () => {
  assert.equal(AVERAGE_ORDERS_PER_SECOND, 50000 / (8 * 3600));
  const average = readConfig({ BENCH_PROFILE: "average" });
  assert.equal(average.orders, 50_000);
  assert.equal(average.duration, 28_800);
  const stress = readConfig({ BENCH_PROFILE: "stress" });
  assert.equal(stress.duration, 1440);
  const burst = readConfig({ BENCH_MODE: "creation", BENCH_PROFILE: "burst" });
  assert.equal(burst.rate, null);
  assert.equal(burst.riders, 0);
  assert.throws(() => readConfig({ BENCH_RATE: "-1" }));
  assert.throws(() => readConfig({ BENCH_ORDERS: "100001" }));
  assert.throws(() => readConfig({ BENCH_MODE: "bad" }));
});

it("refuses production and non-loopback datastores", () => {
  const local = { NODE_ENV: "test", ENABLE_EVAL_HOOKS: true,
    DATABASE_URL: "postgresql://localhost/db", REDIS_URL: "redis://127.0.0.1:6379" };
  assert.doesNotThrow(() => requireLocalDatastores(local));
  assert.throws(() => requireLocalDatastores({ ...local, NODE_ENV: "production" }));
  assert.throws(() => requireLocalDatastores({ ...local, ENABLE_EVAL_HOOKS: false }));
  assert.throws(() => requireLocalDatastores({ ...local, REDIS_URL: "redis://example.com" }));
});

it("reports nearest-rank percentiles and bounds reservoir size", () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual(summarize(samples), { count: 100, p50: 50, p95: 95, p99: 99, max: 100, mean: 50.5 });
  assert.equal(summarize([]).p95, null);
  const reservoir = new Reservoir(10);
  for (const sample of samples) reservoir.add(sample);
  assert.equal(reservoir.report().count, 100);
  assert.equal(reservoir.report().sampled, 10);
});

it("records HTTP operation failures and computes datastore counter deltas", async () => {
  const metrics = new RequestMetrics();
  assert.equal(await metrics.time("create", async () => 42), 42);
  await assert.rejects(metrics.time("create", async () => { throw new Error("bad request"); }));
  assert.equal(metrics.report().create.failures, 1);
  assert.equal(metrics.report().create.latency_ms.count, 2);
  const before = parseRedisInfo("# Stats\r\ntotal_commands_processed:10\r\n");
  const after = parseRedisInfo("# Stats\r\ntotal_commands_processed:17\r\n");
  assert.deepEqual(delta(before, after, ["total_commands_processed"]), { total_commands_processed: 7 });
});
