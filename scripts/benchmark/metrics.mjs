import { performance } from "node:perf_hooks";

export function summarize(samples) {
  if (!samples.length) return { count: 0, p50: null, p95: null, p99: null, max: null, mean: null };
  const sorted = [...samples].sort((a, b) => a - b);
  const round = value => Number(value.toFixed(2));
  const percentile = fraction => round(sorted[Math.ceil(fraction * sorted.length) - 1]);
  return { count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99),
    max: round(sorted.at(-1)), mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length) };
}

// Keep memory bounded for millions of offers polls while still retaining all
// order/dispatch measurements. Reservoir sampling is uniform over requests.
export class Reservoir {
  constructor(limit = 20_000) {
    this.limit = limit;
    this.count = 0;
    this.samples = [];
  }
  add(value) {
    this.count++;
    if (this.samples.length < this.limit) this.samples.push(value);
    else {
      const index = Math.floor(Math.random() * this.count);
      if (index < this.limit) this.samples[index] = value;
    }
  }
  report() {
    return { ...summarize(this.samples), count: this.count, sampled: this.samples.length };
  }
}

export class RequestMetrics {
  constructor() {
    this.operations = new Map();
  }
  async time(name, fn) {
    const entry = this.operations.get(name) ?? { latency: new Reservoir(), failures: 0 };
    this.operations.set(name, entry);
    const start = performance.now();
    try { return await fn(); }
    catch (error) { entry.failures++; throw error; }
    finally { entry.latency.add(performance.now() - start); }
  }
  report() {
    return Object.fromEntries([...this.operations].map(([name, entry]) => [name, {
      failures: entry.failures, latency_ms: entry.latency.report(),
    }]));
  }
}

export function parseRedisInfo(info) {
  return Object.fromEntries(info.split(/\r?\n/).filter(line => line && !line.startsWith("#") && line.includes(":"))
    .map(line => { const i = line.indexOf(":"); return [line.slice(0, i), line.slice(i + 1)]; }));
}

export function delta(before, after, keys) {
  return Object.fromEntries(keys.map(key => [key, Number(after[key] ?? 0) - Number(before[key] ?? 0)]));
}
