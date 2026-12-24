import type { FastifyInstance } from "fastify";
import type { FastifyReply } from "fastify";
import { redisClient } from "../../config/redis.js";
import { getTrackingSnapshot, trackingChannel } from "./orderTrackingService.js";
import { z } from "zod";

const paramsSchema = z.object({ id: z.string().uuid() });

function sendTrackingEvent(
  reply: FastifyReply,
  snapshot: Awaited<ReturnType<typeof getTrackingSnapshot>>,
): void {
  reply.raw.write(`event: tracking\ndata: ${JSON.stringify(snapshot)}\n\n`);
}

export async function registerOrderTrackingRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get(
    "/api/orders/:id/tracking",
    {
      preHandler: app.requireRole("customer", "admin"),
      schema: {
        tags: ["Orders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request) => {
      const { id } = paramsSchema.parse(request.params);
      return getTrackingSnapshot(id, request.user, request.log);
    },
  );

  app.get(
    "/api/orders/:id/tracking/events",
    {
      preHandler: app.requireRole("customer", "admin"),
      schema: {
        tags: ["Orders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const { id } = paramsSchema.parse(request.params);
      await getTrackingSnapshot(id, request.user, request.log);

      const subscriber = redisClient.duplicate();
      await subscriber.connect();

      let closed = false;
      let initialized = false;
      let refreshQueued = false;
      let refreshQueue = Promise.resolve();
      let heartbeat: NodeJS.Timeout | undefined;
      let resolveClosed: (() => void) | undefined;

      const cleanup = () => {
        if (closed) {
          return;
        }
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
        }
        void subscriber
          .unsubscribe(trackingChannel(id))
          .then(() => subscriber.quit())
          .catch((error: unknown) => {
            request.log.error({ err: error }, "Failed to close tracking subscriber");
          });
        resolveClosed?.();
      };

      subscriber.on("error", (error) => {
        request.log.error({ err: error }, "Tracking Redis subscriber error");
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
        cleanup();
      });

      const refresh = () => {
        if (closed) {
          return;
        }
        if (!initialized) {
          refreshQueued = true;
          return;
        }
        refreshQueue = refreshQueue
          .then(async () => {
            if (!closed) {
              sendTrackingEvent(
                reply,
                await getTrackingSnapshot(id, request.user, request.log),
              );
            }
          })
          .catch((error: unknown) => {
            request.log.error({ err: error }, "Failed to refresh order tracking");
            if (!reply.raw.writableEnded) {
              reply.raw.end();
            }
            cleanup();
          });
      };

      await subscriber.subscribe(trackingChannel(id), refresh);
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      reply.raw.on("close", cleanup);
      heartbeat = setInterval(() => {
        if (!closed) {
          reply.raw.write(": keepalive\n\n");
        }
      }, 15_000);

      try {
        sendTrackingEvent(
          reply,
          await getTrackingSnapshot(id, request.user, request.log),
        );
        initialized = true;
        if (refreshQueued) {
          refresh();
        }
      } catch (error) {
        request.log.error({ err: error }, "Failed to start order tracking stream");
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
        cleanup();
      }

      await new Promise<void>((resolve) => {
        resolveClosed = resolve;
        if (closed) {
          resolve();
        }
      });
    },
  );
}
