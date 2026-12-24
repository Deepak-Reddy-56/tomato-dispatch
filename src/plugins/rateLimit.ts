import type { FastifyRequest } from "fastify";
import { redisClient } from "../config/redis.js";
import { AppError } from "../utils/errors.js";

// Redis-backed fixed window. Lua makes increment and initial expiry atomic.
export function limitRequests(scope: string, max: number, seconds = 60) {
  return async (request: FastifyRequest) => {
    const identity = request.user?.sub ?? request.ip;
    const count = await redisClient.eval(`
      local n = redis.call('INCR', KEYS[1])
      if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
      return n
    `, { keys: [`rate:${scope}:${identity}`], arguments: [String(seconds)] });
    if (Number(count) > max) {
      throw new AppError(429, "RATE_LIMITED", "Too many requests; try again later");
    }
  };
}
