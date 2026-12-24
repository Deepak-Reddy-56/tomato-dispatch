// Dedicated API process so resource measurements exclude the load generator.
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { buildApp } from "../../src/app.js";
import { pool } from "../../src/config/database.js";
import { startDispatchOutboxWorker } from "../../src/modules/dispatch/dispatchOutboxWorker.js";

const app = await buildApp({ logger: false });
const delay = monitorEventLoopDelay({ resolution: 20 });
delay.enable();
const cpuStart = process.cpuUsage();
const start = performance.now();
let peakRss = 0;
let peakHeap = 0;
let peakWaiting = 0;
let peakConnections = 0;
let cycleCount = 0;
let createdOffers = 0;
let cycleMs = 0;
let workerErrors = 0;
let stopping = false;
startDispatchOutboxWorker(app, { onCycle: result => {
  cycleCount++;
  createdOffers += result.offers;
  cycleMs += result.durationMs;
  if (result.failed) workerErrors++;
} });

function sample() {
  const mem = process.memoryUsage();
  peakRss = Math.max(peakRss, mem.rss);
  peakHeap = Math.max(peakHeap, mem.heapUsed);
  peakWaiting = Math.max(peakWaiting, pool.waitingCount);
  peakConnections = Math.max(peakConnections, pool.totalCount);
}
function stats() {
  sample();
  const cpu = process.cpuUsage(cpuStart);
  return {
    api_cpu_seconds: (cpu.user + cpu.system) / 1e6,
    api_mean_cpu_percent_of_one_core: (cpu.user + cpu.system) / (performance.now() - start) / 10,
    api_peak_rss_mib: peakRss / 2 ** 20,
    api_peak_heap_mib: peakHeap / 2 ** 20,
    api_event_loop_p95_ms: delay.percentile(95) / 1e6,
    pg_pool_peak_waiting: peakWaiting,
    pg_pool_peak_connections: peakConnections,
    worker_cycles: cycleCount,
    worker_offers_created: createdOffers,
    worker_mean_cycle_ms: cycleCount ? cycleMs / cycleCount : null,
    worker_errors: workerErrors,
  };
}
const timer = setInterval(sample, 250);
const base = await app.listen({ host: "127.0.0.1", port: 0 });

async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  try {
    await app.close();
    await pool.end();
    delay.disable();
    if (process.connected) process.send({ type: "stopped", stats: stats() }, () => process.disconnect());
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  }
}
process.on("message", message => {
  if (message?.type === "stats" && process.connected) process.send({ type: "stats", stats: stats() });
  if (message?.type === "stop") void stop();
});
process.once("disconnect", () => void stop());
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
process.send({ type: "ready", base });
