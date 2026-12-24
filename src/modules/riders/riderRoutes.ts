import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Errors } from "../../utils/errors.js";
import { updateRiderLocations } from "./riderLocationService.js";

const riderParamsSchema = z.object({
  id: z.string().uuid(),
});

const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export async function registerRiderRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/api/riders/:id/location",
    {
      preHandler: app.requireRole("rider"),
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["latitude", "longitude"],
          additionalProperties: false,
          properties: {
            latitude: { type: "number", minimum: -90, maximum: 90 },
            longitude: { type: "number", minimum: -180, maximum: 180 },
          },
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
