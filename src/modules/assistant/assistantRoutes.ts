import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireApplicationSession } from "../accounts/sessionService.js";
import { limitRequests } from "../../plugins/rateLimit.js";
import { askCustomer, askRestaurant } from "./assistantService.js";

const question = z.string().trim().min(1).max(500);
const customerInput = z.object({
  question, order_id: z.string().uuid().optional(),
  budget_cents: z.number().int().min(1).max(10000000).optional(),
  dish: z.string().trim().min(1).max(60).optional(),
}).strict();
const restaurantInput = z.object({
  question, days: z.union([z.literal(7), z.literal(30)]).optional(),
  discount_percent: z.number().int().min(1).max(50).optional(),
}).strict();
const common = { tags: ["Application assistants"], security: [{ bearerAuth: [] }] };
const questionProperty = { type: "string", minLength: 1, maxLength: 500 };
export async function registerAssistantRoutes(app: FastifyInstance) {
  app.post("/api/portal/customer/assistant", {
    preHandler: [app.requireRole("customer"), limitRequests("customer-assistant", 12)],
    bodyLimit: 4096,
    preValidation: async request => { customerInput.parse(request.body); },
    schema: { ...common, description: "Read-only grounded menu, deal and owned-order assistant.",
      body: { type: "object", required: ["question"], additionalProperties: false, properties: {
        question: questionProperty, order_id: { type: "string", format: "uuid" },
        budget_cents: { type: "integer", minimum: 1, maximum: 10000000 }, dish: { type: "string", minLength: 1, maxLength: 60 },
      } } },
  }, async request => {
    requireApplicationSession(request.user);
    return askCustomer(customerInput.parse(request.body), request.user);
  });
  app.post("/api/portal/restaurant/assistant", {
    preHandler: [app.requireRole("restaurant"), limitRequests("restaurant-assistant", 12)],
    bodyLimit: 4096,
    preValidation: async request => { restaurantInput.parse(request.body); },
    schema: { ...common, description: "Read-only analytics and discount scenarios scoped to this authenticated kitchen.",
      body: { type: "object", required: ["question"], additionalProperties: false, properties: {
        question: questionProperty, days: { type: "integer", enum: [7,30] },
        discount_percent: { type: "integer", minimum: 1, maximum: 50 },
      } } },
  }, async request => {
    requireApplicationSession(request.user);
    return askRestaurant(restaurantInput.parse(request.body), request.user);
  });
}
