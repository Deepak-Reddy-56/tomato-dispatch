import { limitRequests } from "../../plugins/rateLimit.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { askSupport } from "./supportService.js";

const inputSchema = z.object({
  order_id: z.string().uuid(),
  question: z.string().trim().min(1).max(500),
});

export async function registerSupportRoutes(app: FastifyInstance) {
  app.post("/api/support/ask", {
    preHandler: [app.requireRole("customer", "admin"), limitRequests("support", 30)],
    schema: {
      tags: ["Support"],
      security: [{ bearerAuth: [] }],
      body: {
        type: "object", required: ["order_id", "question"], additionalProperties: false,
        properties: {
          order_id: { type: "string", format: "uuid" },
          question: { type: "string", minLength: 1, maxLength: 500 },
        },
      },
    },
  }, async request => {
    const input = inputSchema.parse(request.body);
    return askSupport(input.order_id, input.question, request.user);
  });
}
