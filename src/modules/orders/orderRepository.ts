import type { PoolClient } from "pg";
import { pool } from "../../config/database.js";
import type { CatalogPrice } from "../restaurants/menuPricing.js";
import type { OrderStatus } from "./orderState.js";

export type MenuItemRow = CatalogPrice & { id: string; name: string };

export type OrderRow = {
  id: string;
  status: OrderStatus;
  total_cents: number;
  request_hash: string | null;
};

export type OrderItemToInsert = {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  baseUnitPriceCents: number;
};

export type OrderForStatusUpdate = {
  id: string;
  customer_id: string;
  restaurant_id: string;
  assigned_rider_id: string | null;
  status: OrderStatus;
  payment_status: "PENDING" | "SUCCEEDED" | "FAILED";
  delivery_confirmation_required: boolean;
  delivery_latitude: number | null;
  delivery_longitude: number | null;
};

export type OrderDetailItem = {
  menu_item_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
};

export type OrderDetailRow = {
  id: string;
  customer_id: string;
  restaurant_id: string;
  assigned_rider_id: string | null;
  status: OrderStatus;
  payment_status: "PENDING" | "SUCCEEDED" | "FAILED";
  total_cents: number;
  created_at: Date;
  status_changed_at: Date;
  items: OrderDetailItem[];
};

export async function findAvailableMenuItems(
  client: PoolClient,
  restaurantId: string,
  menuItemIds: string[],
  customerId: string,
): Promise<MenuItemRow[]> {
  const result = await client.query<MenuItemRow>(
    `SELECT menu_items.id, menu_items.name, menu_items.price_cents,
            menu_items.discount_percent, menu_items.discount_ends_at
     FROM menu_items
     JOIN actors AS restaurants
       ON restaurants.id = menu_items.restaurant_id
      AND restaurants.role = 'restaurant'
     WHERE menu_items.restaurant_id = $1
       AND menu_items.id = ANY($2::uuid[])
       AND menu_items.active = true
       AND menu_items.available = true
       AND (NOT EXISTS (SELECT 1 FROM account_credentials WHERE actor_id=$3)
         OR EXISTS (SELECT 1 FROM account_credentials c JOIN restaurant_locations l ON l.restaurant_id=c.actor_id
                    WHERE c.actor_id=$1 AND c.approval_status='approved'))
     ORDER BY menu_items.id FOR SHARE OF menu_items`,
    [restaurantId, menuItemIds, customerId],
  );
  return result.rows;
}

export async function findOrderByIdempotencyKey(
  client: PoolClient,
  customerId: string,
  idempotencyKey: string,
): Promise<OrderRow | undefined> {
  const result = await client.query<OrderRow>(
    `SELECT id, status, total_cents, request_hash
     FROM orders
     WHERE customer_id = $1
       AND idempotency_key = $2`,
    [customerId, idempotencyKey],
  );
  return result.rows[0];
}

export async function insertOrder(
  client: PoolClient,
  customerId: string,
  restaurantId: string,
  deliveryLocation: { latitude: number; longitude: number } | undefined,
  idempotencyKey: string,
  requestHash: string,
  totalCents: number,
): Promise<OrderRow | undefined> {
  const result = await client.query<OrderRow>(
    `INSERT INTO orders
       (customer_id, restaurant_id, delivery_latitude, delivery_longitude,
        total_cents, idempotency_key, request_hash, delivery_confirmation_required)
     VALUES ($1, $2, $3, $4, $5, $6, $7,
       EXISTS (SELECT 1 FROM account_credentials WHERE actor_id = $1))
     ON CONFLICT (customer_id, idempotency_key) DO NOTHING
     RETURNING id, status, total_cents, request_hash`,
    [
      customerId,
      restaurantId,
      deliveryLocation?.latitude ?? null,
      deliveryLocation?.longitude ?? null,
      totalCents,
      idempotencyKey,
      requestHash,
    ],
  );
  return result.rows[0];
}

export async function findOrderForStatusUpdate(
  client: PoolClient,
  orderId: string,
): Promise<OrderForStatusUpdate | undefined> {
  const result = await client.query<OrderForStatusUpdate>(
    `SELECT id, customer_id, restaurant_id, assigned_rider_id,
            status, payment_status, delivery_confirmation_required,
            delivery_latitude, delivery_longitude
     FROM orders
     WHERE id = $1
     FOR UPDATE`,
    [orderId],
  );
  return result.rows[0];
}

export async function updateOrderStatus(
  client: PoolClient,
  orderId: string,
  status: OrderStatus,
): Promise<OrderRow | undefined> {
  const result = await client.query<OrderRow>(
    `UPDATE orders
     SET status = $2, status_changed_at = clock_timestamp()
     WHERE id = $1
     RETURNING id, status, total_cents, request_hash`,
    [orderId, status],
  );
  return result.rows[0];
}

export async function enqueueOrderForDispatch(
  client: PoolClient,
  orderId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO dispatch_outbox (order_id)
     VALUES ($1)
     ON CONFLICT (order_id) DO NOTHING`,
    [orderId],
  );
}

export async function findOrderDetails(
  orderId: string,
): Promise<OrderDetailRow | undefined> {
  const result = await pool.query<OrderDetailRow>(
    `SELECT orders.id,
            orders.customer_id,
            orders.restaurant_id,
            orders.assigned_rider_id,
            orders.status,
            orders.payment_status,
            orders.total_cents,
            orders.created_at,
            orders.status_changed_at,
            COALESCE(
              json_agg(
                json_build_object(
                  'menu_item_id', order_items.menu_item_id,
                  'name', order_items.item_name,
                  'quantity', order_items.quantity,
                  'unit_price_cents', order_items.unit_price_cents
                )
                ORDER BY order_items.id
              ) FILTER (WHERE order_items.id IS NOT NULL),
              '[]'::json
            ) AS items
     FROM orders
     LEFT JOIN order_items ON order_items.order_id = orders.id
     WHERE orders.id = $1
     GROUP BY orders.id`,
    [orderId],
  );
  return result.rows[0];
}

export async function insertOrderItems(
  client: PoolClient,
  orderId: string,
  items: OrderItemToInsert[],
): Promise<void> {
  await client.query(
    `INSERT INTO order_items
       (order_id, menu_item_id, item_name, quantity, unit_price_cents, base_unit_price_cents)
     SELECT $1, menu_item_id, item_name, quantity, unit_price_cents, base_unit_price_cents
     FROM UNNEST($2::uuid[], $3::text[], $4::integer[], $5::integer[], $6::integer[])
       AS item_values(menu_item_id, item_name, quantity, unit_price_cents, base_unit_price_cents)`,
    [
      orderId,
      items.map((item) => item.menuItemId),
      items.map((item) => item.name),
      items.map((item) => item.quantity),
      items.map((item) => item.unitPriceCents),
      items.map((item) => item.baseUnitPriceCents),
    ],
  );
}
