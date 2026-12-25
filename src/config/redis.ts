import { createClient } from "redis";
import type { FastifyInstance } from "fastify";
import { env } from "./env.js";

// Do not queue writes/pings indefinitely while Redis is disconnected.
// Dispatch transactions fail closed and retry the durable PostgreSQL job.
export const redisClient = createClient({ url: env.REDIS_URL, disableOfflineQueue: true });

export async function connectRedis(app: FastifyInstance): Promise<void> {
  redisClient.on("error", (error) => {
    app.log.error({ err: error }, "Redis client error");
  });

  if (!redisClient.isOpen) {
    await redisClient.connect();
  }

  app.addHook("onClose", async () => {
    if (redisClient.isOpen) {
      await redisClient.quit();
    }
  });
}
