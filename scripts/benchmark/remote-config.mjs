import { randomUUID } from "node:crypto";

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function parseRemoteConfig(env = process.env) {
  const base = new URL(env.EVAL_BASE_URL ?? "http://127.0.0.1:3000");
  if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback.has(base.hostname)))
    throw new Error("EVAL_BASE_URL must be HTTPS or loopback HTTP");
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/")
    throw new Error("EVAL_BASE_URL must be an origin");
  if (!loopback.has(base.hostname) && env.CONFIRM_EVAL_SMOKE !== "true")
    throw new Error("Set CONFIRM_EVAL_SMOKE=true only for your isolated evaluator deployment");

  function positive(name, fallback, max) {
    const n = Number(env[name] ?? fallback);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${name} must be 1..${max}`);
    return n;
  }
  function coordinate(name, fallback, bound) {
    const n = Number(env[name] ?? fallback);
    if (env[name] === "" || !Number.isFinite(n) || Math.abs(n) > bound)
      throw new Error(`${name} must be within -${bound}..${bound}`);
    return n;
  }

  const count = positive("REMOTE_ORDERS", 300, 10_000);
  const riderCount = positive("REMOTE_RIDERS", 100, 150);
  const rate = positive("REMOTE_RATE", 3, 25);
  // Keep a margin below the evaluation actors' one-hour token lifetime.
  // The final authenticated HTTP audit takes place after the workload.
  const deadlineSeconds = positive("REMOTE_DEADLINE_SECONDS", 120, 3000);
  if ((count - 1) / rate + 10 > deadlineSeconds)
    throw new Error("REMOTE_DEADLINE_SECONDS must accommodate the arrival schedule plus at least 10 seconds of drain time");
  const runId = env.REMOTE_RUN_ID ?? randomUUID();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId))
    throw new Error("REMOTE_RUN_ID must be a lowercase UUID; never reuse a run ID");

  return { base, count, riderCount, rate, deadlineSeconds, runId,
    near: { lat: coordinate("REMOTE_LAT", 12.84, 84), lng: coordinate("REMOTE_LNG", 77.46, 179) } };
}
