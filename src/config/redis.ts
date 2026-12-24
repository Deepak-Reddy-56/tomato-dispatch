import { createClient } from "redis";
import type { FastifyInstance } from "fastify";
import { env } from "./env.js";

export const redisClient = createClient({ url: env.REDIS_URL });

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
