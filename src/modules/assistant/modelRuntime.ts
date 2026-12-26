import { env } from "../../config/env.js";
import { redisClient } from "../../config/redis.js";
import { selectIntent, type IntentTool, type Selection } from "./intentModel.js";

// A shared budget using fixed UTC minute/day buckets.
// Both order support and portal assistants share the same provider quota.
// The quota is intentionally conservative for the free evaluation profile.
async function reserveProviderCall(): Promise<boolean> {
  if (!redisClient.isReady) return false;
  const now = Date.now();
  const result = await redisClient.eval(`
    local minute = tonumber(redis.call('GET', KEYS[1]) or '0')
    local day = tonumber(redis.call('GET', KEYS[2]) or '0')
    if minute >= tonumber(ARGV[1]) or day >= tonumber(ARGV[2]) then return 0 end
    if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], 120) end
    if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 172800) end
    return 1
  `, { keys: ["ai:quota:minute:" + Math.floor(now / 60000), "ai:quota:day:" + Math.floor(now / 86400000)],
    arguments: [String(env.SUPPORT_MODEL_RPM), String(env.SUPPORT_MODEL_RPD)] });
  return Number(result) === 1;
}

let inFlight = 0;
export async function routeIntent<T extends string>(
  question: string, tools: readonly IntentTool<T>[], fallback: T,
  reserve = reserveProviderCall,
): Promise<Selection<T>> {
  if (!env.SUPPORT_API_KEY || inFlight >= 2) return { name: fallback, mode: "local" };
  inFlight++;
  try {
    return await selectIntent({
      key: env.SUPPORT_API_KEY, baseUrl: env.SUPPORT_API_BASE_URL, model: env.SUPPORT_MODEL, reserve,
    }, question, tools, fallback);
  } finally {
    inFlight--;
  }
}
