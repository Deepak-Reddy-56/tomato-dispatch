import { limitRequests } from "../../plugins/rateLimit.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Errors } from "../../utils/errors.js";
import { updateRiderLocations } from "./riderLocationService.js";

const riderParamsSchema = z.object({
  id: z.string().uuid(),
});

const lat = z.number().min(-85.05112878).max(85.05112878);
const lng = z.number().min(-180).max(180);
const locationSchema = z.union([
  z.object({ latitude: lat, longitude: lng }).strict(),
  z.object({ lat, lng }).strict().transform(({ lat, lng }) => ({ latitude: lat, longitude: lng })),
]);

export async function registerRiderRoutes(app: FastifyInstance): Promise<void> {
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
      const { latitude, longitude } = locationSchema.parse(request.body);

      if (request.user.sub !== id) {
        throw Errors.forbidden("Riders may only update their own location");
      }

      await updateRiderLocations([
        { riderId: id, latitude, longitude },
      ]);

      return reply.code(204).send();
    },
  );
}
