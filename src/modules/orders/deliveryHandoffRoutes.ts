import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireApplicationSession } from "../accounts/sessionService.js";
import { limitRequests } from "../../plugins/rateLimit.js";
import { requestDeliveryHandoff, confirmDeliveryHandoff } from "./deliveryHandoffService.js";

const params = z.object({ id: z.string().uuid() });
const body = z.object({ request_id: z.string().uuid() }).strict();
const schema = {
  tags: ["Orders"],
  security: [{ bearerAuth: [] }],
  params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
};
export async function registerDeliveryHandoffRoutes(app: FastifyInstance) {
  app.post("/api/orders/:id/delivery-request", {
    preHandler: [app.requireRole("rider"), limitRequests("delivery-request", 30)],
    schema: { ...schema, description: "Assigned application rider requests handover after proximity verification." },
  }, async (request) => {
    requireApplicationSession(request.user);
    const { id } = params.parse(request.params);
    return requestDeliveryHandoff(id, request.user.sub);
  });
  app.post("/api/orders/:id/delivery-confirmation", {
    preHandler: [app.requireRole("customer"), limitRequests("delivery-confirmation", 30)],
    schema: { ...schema, description: "Owning application customer confirms receipt of the active handover request.",
      body: { type: "object", additionalProperties: false, required: ["request_id"],
        properties: { request_id: { type: "string", format: "uuid" } } },
    },
  }, async (request) => {
    requireApplicationSession(request.user);
    const { id } = params.parse(request.params);
    const { request_id } = body.parse(request.body);
    return confirmDeliveryHandoff(id, request.user.sub, request_id);
  });
}
