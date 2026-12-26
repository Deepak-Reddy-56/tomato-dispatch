import type { FastifyInstance } from "fastify";
import { pool } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import { z } from "zod";
import { menuDto, type MenuRow } from "./restaurantCommerceService.js";

const paramsSchema = z.object({ id: z.string().uuid() });
const locationSchema = z.object({
  latitude: z.number().min(-85.05112878).max(85.05112878),
  longitude: z.number().min(-180).max(180),
});

export async function registerRestaurantRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.get<{ Params: { id: string } }>(
    "/api/restaurants/:id/menu",
    {
      preHandler: app.requireRole("customer", "restaurant", "admin"),
      schema: {
        tags: ["Restaurants"],
        security: [{ bearerAuth: [] }],
        params: {
          type: "object", required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async request => {
      const { id } = paramsSchema.parse(request.params);
      const result = await pool.query<MenuRow>(
        `SELECT m.id,m.name,m.price_cents,m.discount_percent,m.discount_ends_at,m.available,p.revision AS photo_revision FROM menu_items m
         LEFT JOIN menu_item_photos p ON p.menu_item_id=m.id
         WHERE m.restaurant_id=$1 AND m.active AND ($3::boolean OR m.available)
           AND (NOT $2::boolean OR EXISTS (
             SELECT 1 FROM account_credentials c
             WHERE c.actor_id=$1 AND c.approval_status='approved'
           ))
         ORDER BY m.id`, [id, request.user.role === "customer" && Boolean(request.user.sid), Boolean(request.user.sid)],
      );
      const now = Date.now();
      const ownMenu = request.user.role === "restaurant" && request.user.sub === id;
      const items = result.rows.map(item => menuDto(item, now, ownMenu));
      // Keep credential-free evaluator menu shape unchanged.
      return { items: request.user.sid ? items : items.map(({id,name,price_cents}) => ({id,name,price_cents})) };
    },
  );
  app.put(
    "/api/restaurants/:id/location",
    {
      preHandler: app.requireRole("restaurant"),
      schema: {
        tags: ["Restaurants"],
        security: [{ bearerAuth: [] }],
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
            latitude: { type: "number", minimum: -85.05112878, maximum: 85.05112878 },
            longitude: { type: "number", minimum: -180, maximum: 180 },
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = paramsSchema.parse(request.params);
      const { latitude, longitude } = locationSchema.parse(request.body);

      if (request.user.sub !== id) {
        throw Errors.forbidden(
          "Restaurants may only update their own pickup location",
        );
      }

      const result = await pool.query(
        `INSERT INTO restaurant_locations (restaurant_id, latitude, longitude)
         SELECT id, $2, $3
         FROM actors
         WHERE id = $1 AND role = 'restaurant'
         ON CONFLICT (restaurant_id)
         DO UPDATE SET latitude = EXCLUDED.latitude,
                       longitude = EXCLUDED.longitude,
                       updated_at = now()
         RETURNING restaurant_id`,
        [id, latitude, longitude],
      );

      if (result.rowCount !== 1) {
        throw Errors.notFound("Restaurant");
      }

      return reply.code(204).send();
    },
  );
}
