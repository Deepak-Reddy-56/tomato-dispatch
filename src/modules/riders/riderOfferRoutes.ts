import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Errors } from "../../utils/errors.js";
import {
  acceptRiderOffer,
  declineRiderOffer,
  listRiderOffers,
} from "../dispatch/dispatchOfferService.js";

const paramsSchema = z.object({
  id: z.string().uuid(),
  offerId: z.string().uuid().optional(),
});

function assertOwnRiderPath(
  request: { user: { sub: string }; params: unknown },
): { id: string; offerId?: string } {
  const params = paramsSchema.parse(request.params);
  if (params.id !== request.user.sub) {
    throw Errors.forbidden("Riders may only access their own offers");
  }
  return params;
}

export async function registerRiderOfferRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get(
    "/api/riders/:id/offers",
    {
      preHandler: app.requireRole("rider"),
      schema: {
        tags: ["Riders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request) => {
      const { id } = assertOwnRiderPath(request);
      return listRiderOffers(id);
    },
  );

  app.post(
    "/api/riders/:id/offers/:offerId/accept",
    {
      preHandler: app.requireRole("rider"),
      schema: {
        tags: ["Riders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id", "offerId"],
          properties: {
            id: { type: "string", format: "uuid" },
            offerId: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request) => {
      const { id, offerId } = assertOwnRiderPath(request);
      if (!offerId) {
        throw Errors.notFound("Offer");
      }
      return acceptRiderOffer(offerId, id);
    },
  );

  app.post(
    "/api/riders/:id/offers/:offerId/decline",
    {
      preHandler: app.requireRole("rider"),
      schema: {
        tags: ["Riders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id", "offerId"],
          properties: {
            id: { type: "string", format: "uuid" },
            offerId: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request, reply) => {
      const { id, offerId } = assertOwnRiderPath(request);
      if (!offerId) {
        throw Errors.notFound("Offer");
      }
      await declineRiderOffer(offerId, id);
      return reply.code(204).send();
    },
  );
}
