import type { FastifyInstance } from "fastify";
import { Errors } from "../../utils/errors.js";
import {
  changeOrderStatus,
  createOrder,
  getOrderForActor,
} from "./orderService.js";
import {
  createOrderSchema,
  updateOrderStatusSchema,
} from "./orderSchema.js";
import { orderStatuses } from "./orderState.js";

export async function registerOrderRoutes(app: FastifyInstance) {
  app.post(
    "/api/orders",
    {
      preHandler: app.requireRole("customer"),
      schema: {
        tags: ["Orders"],
        security: [{ bearerAuth: [] }],
        headers: {
          type: "object",
          required: ["idempotency-key"],
          properties: {
            "idempotency-key": { type: "string", minLength: 1, maxLength: 255 },
          },
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["restaurant_id", "delivery_location", "items"],
          properties: {
            restaurant_id: { type: "string", format: "uuid" },
            delivery_location: {
              type: "object",
              required: ["latitude", "longitude"],
              additionalProperties: false,
              properties: {
                latitude: { type: "number", minimum: -90, maximum: 90 },
                longitude: { type: "number", minimum: -180, maximum: 180 },
              },
            },
            items: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["menu_item_id", "quantity"],
                properties: {
                  menu_item_id: { type: "string", format: "uuid" },
                  quantity: { type: "integer", minimum: 1, maximum: 1000 },
                },
              },
            },
          },
        },
        response: {
          201: {
            type: "object",
            required: ["id", "status", "total"],
            properties: {
              id: { type: "string", format: "uuid" },
              status: { type: "string" },
              total: { type: "integer", description: "Total in integer minor units (paise for INR)" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const idempotencyKey = request.headers["idempotency-key"];
      if (
        typeof idempotencyKey !== "string" ||
        idempotencyKey.trim().length === 0 ||
        idempotencyKey.length > 255
      ) {
        throw Errors.badRequest(
          "INVALID_IDEMPOTENCY_KEY",
          "A non-empty Idempotency-Key header of at most 255 characters is required",
        );
      }

      const input = createOrderSchema.parse(request.body);
      const order = await createOrder(
        input,
        request.user.sub,
        idempotencyKey.trim(),
      );

      return reply.code(201).send({
        id: order.id,
        status: order.status,
        total: order.total_cents,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/orders/:id",
    {
      preHandler: app.authenticate,
      schema: {
        tags: ["Orders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        response: {
          200: {
            type: "object",
            required: ["id", "status", "total", "payment_status", "items"],
            properties: {
              id: { type: "string", format: "uuid" },
              status: { type: "string", enum: orderStatuses },
              total: { type: "integer", description: "Total in integer minor units (paise for INR)" },
              payment_status: {
                type: "string",
                enum: ["PENDING", "SUCCEEDED", "FAILED"],
              },
              created_at: { type: "string", format: "date-time" },
              assigned_rider_id: { type: ["string", "null"], format: "uuid" },
              items: {
                type: "array",
                items: {
                  type: "object",
                  required: [
                    "menu_item_id",
                    "name",
                    "quantity",
                    "unit_price_cents",
                  ],
                  properties: {
                    menu_item_id: { type: "string", format: "uuid" },
                    name: { type: "string" },
                    quantity: { type: "integer" },
                    unit_price_cents: { type: "integer" },
                  },
                },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const order = await getOrderForActor(request.params.id, request.user);
      return {
        id: order.id,
        status: order.status,
        total: order.total_cents,
        payment_status: order.payment_status,
        created_at: order.created_at,
        assigned_rider_id: order.assigned_rider_id,
        items: order.items,
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/status",
    {
      preHandler: app.authenticate,
      schema: {
        tags: ["Orders"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["status"],
          properties: {
            status: { type: "string", enum: orderStatuses },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["id", "status", "total"],
            properties: {
              id: { type: "string", format: "uuid" },
              status: { type: "string", enum: orderStatuses },
              total: { type: "integer", description: "Total in integer minor units (paise for INR)" },
            },
          },
        },
      },
    },
    async (request) => {
      const { status } = updateOrderStatusSchema.parse(request.body);
      const order = await changeOrderStatus(
        request.params.id,
        status,
        request.user,
      );
      return {
        id: order.id,
        status: order.status,
        total: order.total_cents,
      };
    },
  );
}
