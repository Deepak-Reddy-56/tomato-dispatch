export const DAILY_ORDERS = 50_000;
export const ACTIVE_SECONDS = 8 * 60 * 60;
export const AVERAGE_ORDERS_PER_SECOND = DAILY_ORDERS / ACTIVE_SECONDS;
export const profiles = Object.freeze({
  average: AVERAGE_ORDERS_PER_SECOND,
  peak: AVERAGE_ORDERS_PER_SECOND * 10,
  stress: AVERAGE_ORDERS_PER_SECOND * 20,
  burst: null,
});

function number(env, name, fallback, min, max, integer = true) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) || value < min || value > max) {
    throw new Error(`${name} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
  }
  return value;
}

export function readConfig(env = process.env) {
  const profile = env.BENCH_PROFILE ?? "stress";
  if (!Object.hasOwn(profiles, profile)) throw new Error("BENCH_PROFILE must be average, peak, stress or burst");
  const mode = env.BENCH_MODE ?? "dispatch";
  if (!["dispatch", "creation"].includes(mode)) throw new Error("BENCH_MODE must be dispatch or creation");
  const rate = env.BENCH_RATE === undefined ? profiles[profile] : number(env, "BENCH_RATE", 1, 0.1, 1000, false);
  const orders = number(env, "BENCH_ORDERS", DAILY_ORDERS, 1, 100_000);
  const concurrency = number(env, "BENCH_CONCURRENCY", 25, 1, 200);
  const riders = mode === "creation" ? 0 : number(env, "BENCH_RIDERS", 100, 1, 1000);
  const deliveryMs = number(env, "BENCH_DELIVERY_MS", 100, 0, 1_800_000);
  const drainSeconds = number(env, "BENCH_DRAIN_SECONDS", 120, 1, 3600);
  const duration = rate === null ? null : orders / rate;
  // A separate wall-clock cap makes both overloaded and burst runs bounded.
  const timeoutSeconds = number(env, "BENCH_TIMEOUT_SECONDS", Math.ceil((duration ?? orders / 10) + drainSeconds + 60), 1, 172_800);
  return { mode, profile, rate, orders, concurrency, riders, deliveryMs, drainSeconds, duration, timeoutSeconds,
    reportPath: env.BENCH_REPORT || null };
}

export function requireLocalDatastores(env) {
  const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (env.NODE_ENV === "production" || !env.ENABLE_EVAL_HOOKS) {
    throw new Error("Run on a disposable non-production environment with ENABLE_EVAL_HOOKS=true");
  }
  for (const url of [env.DATABASE_URL, env.REDIS_URL]) {
    if (!local.has(new URL(url).hostname)) throw new Error("Benchmark requires loopback PostgreSQL and Redis");
  }
}
