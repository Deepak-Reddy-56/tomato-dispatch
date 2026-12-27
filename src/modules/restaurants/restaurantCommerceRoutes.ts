import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireApplicationSession } from "../accounts/sessionService.js";
import { limitRequests } from "../../plugins/rateLimit.js";
import { getRestaurantAnalytics } from "./restaurantAnalytics.js";
import { setMenuPromotion, listActiveDeals, setMenuAvailability, setMenuPrice } from "./restaurantCommerceService.js";

const period = z.object({ days: z.enum(["7", "30"]).default("7").transform(n => n === "7" ? 7 as const : 30 as const) }).strict();
const deals = z.object({ limit: z.coerce.number().int().min(1).max(50).default(12) }).strict();
const itemParams = z.object({ id: z.string().uuid() });
const priceBody = z.object({ price_cents: z.number().int().min(1).max(1000000) }).strict();
const availabilityBody = z.object({ available: z.boolean() }).strict();
const promotionBody = z.object({
  discount_percent: z.number().int().min(1).max(50),
  duration_hours: z.number().int().min(1).max(168),
}).strict();

const tag = { tags: ["Application commerce"], security: [{ bearerAuth: [] }] };
const itemEndpoint = { ...tag, params: {
  type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } },
} };

export async function registerRestaurantCommerceRoutes(app: FastifyInstance) {
  app.get("/api/portal/restaurant/analytics", {
    preHandler: [app.requireRole("restaurant"), limitRequests("restaurant-analytics", 20)],
    schema: { ...tag, description: "Own restaurant's aggregated 7/30-day placement cohort.",
      querystring: { type: "object", properties: { days: { type: "string", enum: ["7","30"], default: "7" } } },
    },
  }, async request => {
    requireApplicationSession(request.user);
    const input = period.parse(request.query);
    return getRestaurantAnalytics(request.user.sub, input.days);
  });

  app.put("/api/portal/menu/:id/price", {
    preHandler: [app.requireRole("restaurant"), limitRequests("restaurant-menu-price", 30)],
    schema: { ...itemEndpoint, description: "Set the base price of the caller's own active item in integer paise. Existing orders are unchanged.",
      body: { type: "object", required: ["price_cents"], additionalProperties: false,
        properties: { price_cents: { type: "integer", minimum: 1, maximum: 1000000 } } },
    },
  }, async request => {
    requireApplicationSession(request.user);
    const { price_cents } = priceBody.parse(request.body);
    return setMenuPrice(request.user.sub, itemParams.parse(request.params).id, price_cents);
  });

  app.put("/api/portal/menu/:id/availability", {
    preHandler: [app.requireRole("restaurant"), limitRequests("restaurant-availability", 60)],
    schema: { ...itemEndpoint, description: "Temporarily stop or resume orders for the caller's own active menu item.",
      body: { type: "object", required: ["available"], additionalProperties: false,
        properties: { available: { type: "boolean" } } },
    },
  }, async request => {
    requireApplicationSession(request.user);
    const { available } = availabilityBody.parse(request.body);
    return setMenuAvailability(request.user.sub, itemParams.parse(request.params).id, available);
  });

  app.put("/api/portal/menu/:id/promotion", {
    preHandler: [app.requireRole("restaurant"), limitRequests("restaurant-promotions", 30)],
    schema: { ...itemEndpoint, description: "Publish or replace a promotion on the caller's active menu item.",
      body: { type: "object", required: ["discount_percent","duration_hours"], additionalProperties: false,
        properties: { discount_percent: { type: "integer", minimum: 1, maximum: 50 },
          duration_hours: { type: "integer", minimum: 1, maximum: 168 } } },
    },
  }, async request => {
    requireApplicationSession(request.user);
    return setMenuPromotion(request.user.sub, itemParams.parse(request.params).id, promotionBody.parse(request.body));
  });

  app.delete("/api/portal/menu/:id/promotion", {
    preHandler: [app.requireRole("restaurant"), limitRequests("restaurant-promotions", 30)],
    schema: { ...itemEndpoint, description: "Remove a promotion from the caller's active menu item." },
  }, async request => {
    requireApplicationSession(request.user);
    return setMenuPromotion(request.user.sub, itemParams.parse(request.params).id, null);
  });

  app.get("/api/portal/deals", {
    preHandler: [app.requireRole("customer"), limitRequests("customer-deals", 60)],
    schema: { ...tag, description: "Active discounts at approved, pickup-ready restaurants.",
      querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50, default: 12 } } },
    },
  }, async request => {
    requireApplicationSession(request.user);
    return { deals: await listActiveDeals(deals.parse(request.query).limit) };
  });
}
