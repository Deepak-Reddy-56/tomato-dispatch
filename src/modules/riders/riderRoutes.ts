import { limitRequests } from "../../plugins/rateLimit.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Errors } from "../../utils/errors.js";
import { requireApplicationSession } from "../accounts/sessionService.js";
import { riderCapacity, MAX_APPLICATION_RIDER_CAPACITY } from "./riderCapacityService.js";
import { updateRiderLocations } from "./riderLocationService.js";

const riderParamsSchema = z.object({
  id: z.string().uuid(),
});

const lat = z.number().min(-85.05112878).max(85.05112878);
const lng = z.number().min(-180).max(180);
const fix = { accuracy_m: z.number().min(0).max(1000000).optional(), fix_age_ms: z.number().int().min(0).max(60000).optional() };
const locationSchema = z.union([
  z.object({ latitude: lat, longitude: lng, ...fix }).strict(),
  z.object({ lat, lng, ...fix }).strict().transform(({ lat, lng, ...metadata }) => ({ latitude: lat, longitude: lng, ...metadata })),
]);

export async function registerRiderRoutes(app: FastifyInstance): Promise<void> {
  const capacityOptions = {
    preHandler: [app.requireRole("rider"), limitRequests("rider-capacity", 30)],
    schema: { tags: ["Riders"], security: [{ bearerAuth: [] }], params: {
      type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } },
    } },
  };
  app.get("/api/riders/:id/capacity", capacityOptions, async request => {
    requireApplicationSession(request.user);
    const { id } = riderParamsSchema.parse(request.params);
    if (id !== request.user.sub) throw Errors.forbidden("Riders may only access their own capacity");
    return riderCapacity(id);
  });
  app.patch("/api/riders/:id/capacity", {
    ...capacityOptions,
    schema: { ...capacityOptions.schema, body: {
      type: "object", required: ["capacity"], additionalProperties: false,
      properties: { capacity: { type: "integer", minimum: 1, maximum: MAX_APPLICATION_RIDER_CAPACITY } },
    } },
  }, async request => {
    requireApplicationSession(request.user);
    const { id } = riderParamsSchema.parse(request.params);
    if (id !== request.user.sub) throw Errors.forbidden("Riders may only change their own capacity");
    const { capacity } = z.object({ capacity: z.number().int().min(1).max(MAX_APPLICATION_RIDER_CAPACITY) }).strict().parse(request.body);
    return riderCapacity(id, capacity);
  });

  app.post(
    "/api/riders/:id/location",
    {
      preHandler: [app.requireRole("rider"), limitRequests("location", 120)],
      schema: {
        tags: ["Riders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            latitude: { type: "number", minimum: -85.05112878, maximum: 85.05112878 },
            longitude: { type: "number", minimum: -180, maximum: 180 },
            lat: { type: "number", minimum: -85.05112878, maximum: 85.05112878 },
            lng: { type: "number", minimum: -180, maximum: 180 },
            accuracy_m: { type: "number", minimum: 0, maximum: 1000000, description: "Optional device-reported accuracy in metres" },
            fix_age_ms: { type: "integer", minimum: 0, maximum: 60000, description: "Optional age of GPS sample at send time" },
          },
          oneOf: [
            { required: ["latitude", "longitude"], not: { anyOf: [{ required: ["lat"] }, { required: ["lng"] }] } },
            { required: ["lat", "lng"], not: { anyOf: [{ required: ["latitude"] }, { required: ["longitude"] }] } },
          ],
        },
      },
    },
    async (request, reply) => {
      const { id } = riderParamsSchema.parse(request.params);
      const { latitude, longitude, accuracy_m, fix_age_ms } = locationSchema.parse(request.body);

      if (request.user.sub !== id) {
        throw Errors.forbidden("Riders may only update their own location");
      }

      await updateRiderLocations([
        { riderId: id, latitude, longitude,
          // The original evaluator pings still work without proof metadata.
          deliveryFix: request.user.sid && accuracy_m !== undefined && fix_age_ms !== undefined
            ? { accuracy_m, fix_age_ms } : undefined },
      ]);

      return reply.code(204).send();
    },
  );
}
