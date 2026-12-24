import type { FastifyInstance } from "fastify";
import { redisClient } from "../../config/redis.js";

export const trackingChannel = (orderId: string) => `orders:${orderId}:tracking`;
export const riderLocationChannel = (riderId: string) => `riders:${riderId}:location`;

type Listener = () => void;

// One Redis subscriber per API process, not per customer connection.
// Redis distributes invalidations; PostgreSQL/Redis remain the source of truth.
export async function createTrackingHub(app: FastifyInstance) {
  const subscribers = new Map<string, Set<Listener>>();
  const closers = new Set<Listener>();
  const redis = redisClient.duplicate();
  redis.on("error", error => app.log.error({ err: error }, "Tracking subscriber error"));
  await redis.connect();
  const dispatch = (_message: string, channel: string) => {
    for (const listener of subscribers.get(channel) ?? []) listener();
  };
  await redis.pSubscribe("orders:*:tracking", dispatch);
  await redis.pSubscribe("riders:*:location", dispatch);

  app.addHook("preClose", async () => {
    for (const close of [...closers]) close();
    if (redis.isOpen) await redis.quit();
  });

  return {
    listen(channel: string, listener: Listener): () => void {
      const listeners = subscribers.get(channel) ?? new Set<Listener>();
      subscribers.set(channel, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) subscribers.delete(channel);
      };
    },
    registerClose(close: Listener): () => void {
      closers.add(close);
      return () => { closers.delete(close); };
    },
  };
}
