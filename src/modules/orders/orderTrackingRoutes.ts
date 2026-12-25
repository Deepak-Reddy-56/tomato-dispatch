import type { FastifyInstance } from "fastify";
import { getTrackingSnapshot } from "./orderTrackingService.js";
import { createTrackingHub, riderLocationChannel, trackingChannel } from "./trackingHub.js";
import { sessionIsActive } from "../accounts/sessionService.js";
import { z } from "zod";

const paramsSchema = z.object({ id: z.string().uuid() });

export async function registerOrderTrackingRoutes(app: FastifyInstance): Promise<void> {
  const hub = await createTrackingHub(app);
  const options = {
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
  };

  app.get("/api/orders/:id/tracking", options, async request => {
    const { id } = paramsSchema.parse(request.params);
    return getTrackingSnapshot(id, request.user, request.log);
  });

  for (const path of ["/api/orders/:id/track", "/api/orders/:id/tracking/events"]) {
    app.get(path, options, async (request, reply) => {
      const { id } = paramsSchema.parse(request.params);
      // Authenticate ownership before switching to the raw SSE response.
      await getTrackingSnapshot(id, request.user, request.log);
      reply.hijack();
      const stream = reply.raw;
      stream.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      stream.flushHeaders();

      let closed = false;
      let updating = false;
      let dirty = false;
      let riderId: string | null = null;
      let unlistenRider: (() => void) | undefined;
      let timer: NodeJS.Timeout | undefined;
      let unlistenOrder: (() => void) | undefined;
      let unregisterClose: (() => void) | undefined;

      function close() {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        unlistenRider?.();
        unlistenOrder?.();
        unregisterClose?.();
        if (!stream.writableEnded) stream.end();
      }

      function tokenExpired() {
        return request.user.exp !== undefined && request.user.exp * 1000 <= Date.now();
      }

      function send(snapshot: Awaited<ReturnType<typeof getTrackingSnapshot>>) {
        if (closed) return;
        if (tokenExpired()) {
          close();
          return;
        }
        if (riderId !== snapshot.assigned_rider_id) {
          unlistenRider?.();
          riderId = snapshot.assigned_rider_id;
          unlistenRider = riderId ? hub.listen(riderLocationChannel(riderId), refresh) : undefined;
        }
        // Disconnect slow consumers rather than growing an unbounded buffer.
        if (!stream.write(`event: tracking\ndata: ${JSON.stringify(snapshot)}\n\n`)) {
          close();
        } else if (snapshot.status === "DELIVERED" || snapshot.status === "CANCELLED") {
          close();
        }
      }

      async function drain() {
        if (updating || closed) return;
        updating = true;
        try {
          while (dirty && !closed) {
            dirty = false;
            if (!(await sessionIsActive(request.user))) { close(); return; }
            send(await getTrackingSnapshot(id, request.user, request.log));
          }
        } catch (error) {
          request.log.error({ err: error }, "Tracking refresh failed");
          close();
        } finally {
          updating = false;
        }
      }
      function refresh() {
        if (tokenExpired()) {
          close();
          return;
        }
        dirty = true;
        void drain();
      }

      stream.on("close", close);
      unlistenOrder = hub.listen(trackingChannel(id), refresh);
      unregisterClose = hub.registerClose(close);
      // Refresh during quiet periods as well, to detect stale locations and
      // recover from missed Pub/Sub invalidations or a router outage.
      timer = setInterval(refresh, 15_000);
      // Close the race between the first read and subscription.
      refresh();
    });
  }
}
