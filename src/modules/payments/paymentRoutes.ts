import type { FastifyInstance } from "fastify";
import { Errors } from "../../utils/errors.js";
import { paymentSucceededSchema } from "./paymentSchema.js";
import {
  processPaymentSucceeded,
  verifyPaymentSignature,
} from "./paymentService.js";

export async function registerPaymentRoutes(app: FastifyInstance) {
  app.post(
    "/api/payments/webhook",
    {
      bodyLimit: 16 * 1024,
      config: { rawBody: true },
      schema: {
        tags: ["Payments"],
        headers: {
          type: "object",
          required: ["x-signature"],
          properties: {
            "x-signature": { type: "string", minLength: 1, maxLength: 100 },
          },
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["id", "type", "data"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 255 },
            type: { type: "string", enum: ["payment.succeeded"] },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["order_id", "amount"],
              properties: {
                order_id: { type: "string", format: "uuid" },
                amount: { type: "integer", minimum: 0 },
              },
            },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["received", "duplicate"],
            properties: {
              received: { type: "boolean" },
              duplicate: { type: "boolean" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      if (!Buffer.isBuffer(request.rawBody)) {
        throw new Error("Raw webhook body is not available");
      }

      const signature = request.headers["x-signature"];
      if (typeof signature !== "string") {
        throw Errors.unauthorized("Invalid payment webhook signature");
      }
      verifyPaymentSignature(signature, request.rawBody);
      const event = paymentSucceededSchema.parse(request.body);
      const result = await processPaymentSucceeded(event, request.rawBody);

      return reply.code(200).send({ received: true, ...result });
    },
  );
}
