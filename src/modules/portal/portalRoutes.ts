import type { FastifyInstance } from "fastify";
import { createHmac, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { z } from "zod";
import { pool } from "../../config/database.js";
import { env } from "../../config/env.js";
import { requireApplicationSession } from "../accounts/sessionService.js";
import { accountForActor } from "../accounts/accountService.js";
import { Errors, AppError } from "../../utils/errors.js";
import { photoUrl } from "../restaurants/photoUrl.js";
import { limitRequests } from "../../plugins/rateLimit.js";

const tag = { tags: ["Application"], security: [{ bearerAuth: [] }] };
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(24),
  after: z.string().uuid().optional(),
});
const menuItem = z
  .object({
    name: z.string().trim().min(1).max(100),
    price_cents: z.number().int().min(1).max(1000000),
  })
  .strict();
const idSchema = z.object({ id: z.string().uuid() });

async function registerAssets(app: FastifyInstance) {
  // Vite output is generated in the build, never committed. Whitelist only
  // build-produced filenames and never resolve arbitrary request paths.
  const directory = new URL("../../../public/portal/", import.meta.url);
  const assets = new Map<string, { data: Buffer; type: string }>();
  let index: Buffer | undefined;
  try {
    index = await readFile(new URL("index.html", directory));
    for (const filename of await readdir(new URL("assets/", directory))) {
      if (!/^[A-Za-z0-9_-]+\.(js|css|png|webp|woff2)$/.test(filename)) continue;
      const extension = filename.split(".").at(-1);
      const type =
        extension === "js"
          ? "text/javascript; charset=utf-8"
          : extension === "css"
            ? "text/css; charset=utf-8"
            : extension === "woff2"
              ? "font/woff2"
              : `image/${extension}`;
      assets.set(filename, {
        data: await readFile(new URL("assets/" + filename, directory)),
        type,
      });
    }
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  const security =
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
  app.get("/app", { schema: { hide: true } }, (_request, reply) =>
    reply.redirect("/app/"),
  );
  app.get<{ Params: { "*": string } }>(
    "/app/*",
    { schema: { hide: true } },
    (request, reply) => {
      reply
        .header("Content-Security-Policy", security)
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
      const path = request.params["*"];
      if (path.startsWith("assets/")) {
        const asset = assets.get(path.slice("assets/".length));
        if (!asset) throw Errors.notFound("Asset");
        return reply
          .header("Cache-Control", "public, max-age=31536000, immutable")
          .type(asset.type)
          .send(asset.data);
      }
      if (
        !/^(?:|login|customer(?:\/(?:explore|deals|menu|cart|orders|support|receipt\/[0-9a-f-]{36}))?|restaurant(?:\/(?:orders|menu|promotions|analytics|pickup))?|rider(?:\/(?:shift|offers|route|orders))?|admin(?:\/(?:overview|applications|orders))?)\/?$/.test(path)
      )
        throw Errors.notFound("Page");
      if (!index)
        throw new AppError(
          503,
          "PORTAL_BUILD_MISSING",
          "Build the application with npm run build",
        );
      return reply
        .header("Cache-Control", "no-store")
        .type("text/html; charset=utf-8")
        .send(index);
    },
  );
}

export async function registerPortalRoutes(app: FastifyInstance) {
  await registerAssets(app);
  app.get(
    "/api/portal/config",
    { schema: { tags: ["Application"] } },
    async () => ({
      live_demo: env.ENABLE_EVAL_HOOKS,
      mock_payments:
        env.ENABLE_EVAL_HOOKS && env.DEPLOYMENT_PROFILE === "evaluation",
    }),
  );
  app.get(
    "/api/portal/restaurants",
    { preHandler: app.requireRole("customer"), schema: tag },
    async (request) => {
      requireApplicationSession(request.user);
      await accountForActor(request.user.sub, "customer");
      const { limit, after } = page.parse(request.query);
      const { rows } = await pool.query(
        `SELECT c.actor_id AS id,c.display_name AS name,l.latitude,l.longitude,
         (l.restaurant_id IS NOT NULL) AS pickup_ready,
         featured.menu_item_id AS featured_item_id,featured.revision AS featured_revision,
         EXISTS(SELECT 1 FROM menu_items m WHERE m.restaurant_id=c.actor_id AND m.active AND m.available) AS has_menu
       FROM account_credentials c JOIN actors a ON a.id=c.actor_id
       LEFT JOIN restaurant_locations l ON l.restaurant_id=c.actor_id
       LEFT JOIN LATERAL (
         SELECT p.menu_item_id,p.revision FROM menu_item_photos p
         JOIN menu_items m ON m.id=p.menu_item_id
         WHERE m.restaurant_id=c.actor_id AND m.active AND m.available ORDER BY m.id LIMIT 1
       ) featured ON true
       WHERE a.role='restaurant' AND c.approval_status='approved' AND ($1::uuid IS NULL OR c.actor_id>$1)
       ORDER BY c.actor_id LIMIT $2`,
        [after ?? null, limit + 1],
      );
      return {
        restaurants: rows.slice(0, limit).map(({featured_item_id,featured_revision,...restaurant}) => ({...restaurant,featured_photo_url:photoUrl(featured_item_id,featured_revision)})),
        next: rows.length > limit ? rows[limit - 1].id : null,
      };
    },
  );
  app.get("/api/portal/restaurants/:id", { preHandler: app.requireRole("customer"), schema: tag }, async request => {
    requireApplicationSession(request.user);
    const { id } = idSchema.parse(request.params);
    const { rows: [restaurant] } = await pool.query(
      `SELECT c.actor_id AS id,c.display_name AS name,
          EXISTS(SELECT 1 FROM restaurant_locations l WHERE l.restaurant_id=c.actor_id) AS pickup_ready,
          EXISTS(SELECT 1 FROM menu_items m WHERE m.restaurant_id=c.actor_id AND m.active AND m.available) AS has_menu
       FROM account_credentials c JOIN actors a ON a.id=c.actor_id
       WHERE c.actor_id=$1 AND a.role='restaurant' AND c.approval_status='approved'`, [id]);
    if (!restaurant) throw Errors.notFound("Restaurant");
    return restaurant;
  });
  app.get(
    "/api/portal/orders",
    { preHandler: app.authenticate, schema: tag },
    async (request) => {
      requireApplicationSession(request.user);
      const account = await accountForActor(
        request.user.sub,
        request.user.role,
      );
      const { limit, after } = page.parse(request.query);
      // Static, server-selected predicates. The cursor is scoped to the same role;
      // no API accepts a caller-supplied customer/restaurant filter.
      const predicates = {
        customer: "o.customer_id=$1",
        restaurant: "o.restaurant_id=$1",
        rider: "o.assigned_rider_id=$1",
        admin: "$1::uuid IS NOT NULL",
      };
      const predicate = predicates[account.role];
      const { rows } = await pool.query(
        `WITH visible AS NOT MATERIALIZED (
         SELECT o.id,o.status,o.payment_status,o.total_cents AS total,o.created_at,o.assigned_rider_id,
                r.display_name AS restaurant_name,
                CASE WHEN $4::boolean AND h.request_id IS NOT NULL
                  THEN json_build_object('request_id', h.request_id, 'expires_at', h.expires_at)
                  ELSE NULL END AS delivery_request
         FROM orders o JOIN account_credentials c ON c.actor_id=o.customer_id
         JOIN account_credentials r ON r.actor_id=o.restaurant_id
         LEFT JOIN delivery_handoffs h ON h.order_id=o.id
            AND o.status='PICKED_UP' AND h.confirmed_at IS NULL
            AND h.expires_at>statement_timestamp()
         WHERE ${predicate}
       )
       SELECT * FROM visible
       WHERE $2::uuid IS NULL OR (created_at,id) < (SELECT created_at,id FROM visible WHERE id=$2)
       ORDER BY created_at DESC,id DESC LIMIT $3`,
        [account.id, after ?? null, limit + 1, ["customer", "rider"].includes(account.role)],
      );
      return {
        orders: rows.slice(0, limit),
        next: rows.length > limit ? rows[limit - 1].id : null,
      };
    },
  );
  app.get(
    "/api/portal/admin/summary",
    { preHandler: app.requireRole("admin"), schema: tag },
    async (request) => {
      requireApplicationSession(request.user);
      await accountForActor(request.user.sub, "admin");
      const [actors, orders] = await Promise.all([
        pool.query(
          "SELECT a.role, count(*)::int AS count FROM account_credentials c JOIN actors a ON a.id=c.actor_id GROUP BY a.role",
        ),
        pool.query(`SELECT o.status, count(*)::int AS count FROM orders o
        JOIN account_credentials c ON c.actor_id=o.customer_id
        JOIN account_credentials r ON r.actor_id=o.restaurant_id GROUP BY o.status`),
      ]);
      return { accounts: actors.rows, orders: orders.rows };
    },
  );
  app.post(
    "/api/portal/menu",
    {
      preHandler: [
        app.requireRole("restaurant"),
        limitRequests("portal-menu", 30),
      ],
      schema: tag,
    },
    async (request, reply) => {
      requireApplicationSession(request.user);
      await accountForActor(request.user.sub, "restaurant");
      const input = menuItem.parse(request.body);
      const {
        rows: [item],
      } = await pool.query(
        "INSERT INTO menu_items(id,restaurant_id,name,price_cents) VALUES ($1,$2,$3,$4) RETURNING id,name,price_cents",
        [randomUUID(), request.user.sub, input.name, input.price_cents],
      );
      return reply.code(201).send(item);
    },
  );
  app.get("/api/portal/orders/:id/receipt", {
    preHandler: app.requireRole("customer"), schema: tag,
  }, async request => {
    requireApplicationSession(request.user);
    const { id } = idSchema.parse(request.params);
    const { rows: [receipt] } = await pool.query(
      `SELECT o.id,o.created_at,o.total_cents AS total,o.status,r.display_name AS restaurant_name,
          (SELECT json_agg(json_build_object('name',i.item_name,'quantity',i.quantity,
            'unit_price_cents',i.unit_price_cents,'base_unit_price_cents',i.base_unit_price_cents) ORDER BY i.id)
           FROM order_items i WHERE i.order_id=o.id) AS items
       FROM orders o JOIN account_credentials r ON r.actor_id=o.restaurant_id
       WHERE o.id=$1 AND o.customer_id=$2 AND o.payment_status='SUCCEEDED'`,
      [id, request.user.sub]);
    if (!receipt) throw Errors.notFound("Paid receipt");
    return receipt;
  });
  // Payment is deliberately a mock only in the isolated evaluation profile.
  // The browser never receives a signing key. Even the mock calls the existing
  // signed webhook; production has no route to simulate a payment.
  if (env.ENABLE_EVAL_HOOKS && env.DEPLOYMENT_PROFILE === "evaluation") {
    app.post(
      "/api/portal/orders/:id/mock-payment",
      {
        preHandler: [
          app.requireRole("customer"),
          limitRequests("portal-mock-payment", 20),
        ],
        schema: tag,
      },
      async (request) => {
        requireApplicationSession(request.user);
        await accountForActor(request.user.sub, "customer");
        const { id } = idSchema.parse(request.params);
        const {
          rows: [order],
        } = await pool.query<{ total_cents: number }>(
          "SELECT total_cents FROM orders WHERE id=$1 AND customer_id=$2",
          [id, request.user.sub],
        );
        if (!order) throw Errors.notFound("Order");
        const raw = JSON.stringify({
          id: "portal-mock-" + id,
          type: "payment.succeeded",
          data: { order_id: id, amount: order.total_cents },
        });
        const t = Math.floor(Date.now() / 1000);
        const signature = createHmac("sha256", env.WEBHOOK_SECRET)
          .update(`${t}.${raw}`)
          .digest("hex");
        const result = await app.inject({
          method: "POST",
          url: "/api/payments/webhook",
          payload: raw,
          headers: {
            "content-type": "application/json",
            "x-signature": `t=${t},v1=${signature}`,
          },
        });
        if (result.statusCode >= 400)
          throw new AppError(
            result.statusCode,
            "MOCK_PAYMENT_FAILED",
            "Mock payment was not applied",
          );
        return result.json();
      },
    );
  }
}
