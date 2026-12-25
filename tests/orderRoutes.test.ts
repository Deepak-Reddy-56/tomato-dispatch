import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { pool } from "../src/config/database.js";
import { buildApp } from "../src/app.js";

const customerId = randomUUID();
const restaurantId = randomUUID();
const riderId = randomUUID();
const adminId = randomUUID();
const otherCustomerId = randomUUID();
const menuItemId = randomUUID();
let app: Awaited<ReturnType<typeof buildApp>>;
let customerToken: string;
let restaurantToken: string;
let riderToken: string;
let adminToken: string;
let otherCustomerToken: string;

before(async () => {
  await pool.query(
    `INSERT INTO actors (id, role)
     VALUES
       ($1, 'customer'),
       ($2, 'restaurant'),
       ($3, 'rider'),
       ($4, 'admin'),
       ($5, 'customer')`,
    [customerId, restaurantId, riderId, adminId, otherCustomerId],
  );
  await pool.query(
    `INSERT INTO menu_items (id, restaurant_id, name, price_cents)
     VALUES ($1, $2, 'Test meal', 325)`,
    [menuItemId, restaurantId],
  );

  app = await buildApp();
  customerToken = app.jwt.sign({ sub: customerId, role: "customer" });
  restaurantToken = app.jwt.sign({ sub: restaurantId, role: "restaurant" });
  riderToken = app.jwt.sign({ sub: riderId, role: "rider" });
  adminToken = app.jwt.sign({ sub: adminId, role: "admin" });
  otherCustomerToken = app.jwt.sign({
    sub: otherCustomerId,
    role: "customer",
  });
});

after(async () => {
  if (app) {
    await app.close();
  }
  await pool.query("DELETE FROM orders WHERE customer_id = $1", [customerId]);
  await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
  await pool.query(
    "DELETE FROM actors WHERE id = ANY($1::uuid[])",
    [[customerId, restaurantId, riderId, adminId, otherCustomerId]],
  );
  await pool.end();
});

async function createTestOrder(): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: {
      authorization: `Bearer ${customerToken}`,
      "idempotency-key": randomUUID(),
    },
    payload: {
      restaurant_id: restaurantId,
      delivery_location: { latitude: 40.72, longitude: -74.01 },
      items: [{ menu_item_id: menuItemId, quantity: 1 }],
    },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.headers["cache-control"], "no-store");
  return response.json<{ id: string }>().id;
}

function updateStatusRequest(
  orderId: string,
  status: string,
  token: string,
) {
  return app.inject({
    method: "POST",
    url: `/api/orders/${orderId}/status`,
    headers: { authorization: `Bearer ${token}` },
    payload: { status },
  });
}

describe("POST /api/orders", () => {
  it("requires customer authentication", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { "idempotency-key": randomUUID() },
      payload: {
        restaurant_id: restaurantId,
        delivery_location: { latitude: 40.72, longitude: -74.01 },
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      },
    });

    assert.equal(response.statusCode, 401);
  });

  it("rejects an order request without delivery coordinates", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/orders",
      headers: {
        authorization: `Bearer ${customerToken}`,
        "idempotency-key": randomUUID(),
      },
      payload: {
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      },
    });

    assert.equal(response.statusCode, 400);
  });

  it("creates one order for concurrent requests with the same idempotency key", async () => {
    const idempotencyKey = randomUUID();
    const request = () =>
      app.inject({
        method: "POST",
        url: "/api/orders",
        headers: {
          authorization: `Bearer ${customerToken}`,
          "idempotency-key": idempotencyKey,
        },
        payload: {
          restaurant_id: restaurantId,
          delivery_location: { latitude: 40.72, longitude: -74.01 },
          items: [{ menu_item_id: menuItemId, quantity: 2 }],
        },
      });

    const [first, second] = await Promise.all([request(), request()]);
    const firstBody = first.json<{ id: string; status: string; total: number }>();
    const secondBody = second.json<{ id: string; status: string; total: number }>();

    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.equal(firstBody.id, secondBody.id);
    assert.equal(firstBody.status, "PLACED");
    assert.equal(firstBody.total, 650);

    const reusedKeyResponse = await app.inject({
      method: "POST",
      url: "/api/orders",
      headers: {
        authorization: `Bearer ${customerToken}`,
        "idempotency-key": idempotencyKey,
      },
      payload: {
        restaurant_id: restaurantId,
        delivery_location: { latitude: 40.72, longitude: -74.01 },
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      },
    });
    assert.equal(reusedKeyResponse.statusCode, 409);
    assert.equal(
      reusedKeyResponse.json<{ error: { code: string } }>().error.code,
      "IDEMPOTENCY_KEY_REUSED",
    );

    const storedOrder = await pool.query(
      `SELECT count(*)::int AS count
       FROM orders
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, idempotencyKey],
    );
    const storedItems = await pool.query(
      `SELECT count(*)::int AS count
       FROM order_items
       WHERE order_id = $1`,
      [firstBody.id],
    );
    assert.equal(storedOrder.rows[0].count, 1);
    assert.equal(storedItems.rows[0].count, 1);
  });

  it("persists the required delivery point for tracking ETA", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/orders",
      headers: {
        authorization: `Bearer ${customerToken}`,
        "idempotency-key": randomUUID(),
      },
      payload: {
        restaurant_id: restaurantId,
        delivery_location: { latitude: 40.72, longitude: -74.01 },
        items: [{ menu_item_id: menuItemId, quantity: 1 }],
      },
    });

    assert.equal(response.statusCode, 201);
    const orderId = response.json<{ id: string }>().id;
    const storedLocation = await pool.query<{
      delivery_latitude: number;
      delivery_longitude: number;
    }>(
      `SELECT delivery_latitude, delivery_longitude
       FROM orders WHERE id = $1`,
      [orderId],
    );
    assert.deepEqual(storedLocation.rows[0], {
      delivery_latitude: 40.72,
      delivery_longitude: -74.01,
    });
  });
});

describe("order status and lookup", () => {
  it("enforces payment, role ownership, rider assignment, and legal transitions", async () => {
    const orderId = await createTestOrder();

    const unpaidAcceptance = await updateStatusRequest(
      orderId,
      "ACCEPTED",
      restaurantToken,
    );
    assert.equal(unpaidAcceptance.statusCode, 409);
    assert.equal(
      unpaidAcceptance.json<{ error: { code: string } }>().error.code,
      "PAYMENT_REQUIRED",
    );

    const customerAcceptance = await updateStatusRequest(
      orderId,
      "ACCEPTED",
      customerToken,
    );
    assert.equal(customerAcceptance.statusCode, 403);

    await pool.query(
      "UPDATE orders SET payment_status = 'SUCCEEDED' WHERE id = $1",
      [orderId],
    );
    assert.equal(
      (await updateStatusRequest(orderId, "ACCEPTED", restaurantToken))
        .statusCode,
      200,
    );
    assert.equal(
      (await updateStatusRequest(orderId, "READY", restaurantToken))
        .statusCode,
      200,
    );

    const unassignedRider = await updateStatusRequest(
      orderId,
      "PICKED_UP",
      riderToken,
    );
    assert.equal(unassignedRider.statusCode, 403);

    await pool.query(
      "UPDATE orders SET assigned_rider_id = $2 WHERE id = $1",
      [orderId, riderId],
    );
    assert.equal(
      (await updateStatusRequest(orderId, "PICKED_UP", riderToken)).statusCode,
      200,
    );
    assert.equal(
      (await updateStatusRequest(orderId, "DELIVERED", riderToken)).statusCode,
      200,
    );

    const customerOrder = await app.inject({
      method: "GET",
      url: `/api/orders/${orderId}`,
      headers: { authorization: `Bearer ${customerToken}` },
    });
    assert.equal(customerOrder.statusCode, 200);
    const orderDetails = customerOrder.json<{
      status: string;
      total: number;
      items: Array<{
        menu_item_id: string;
        name: string;
        quantity: number;
        unit_price_cents: number;
      }>;
    }>();
    assert.equal(orderDetails.status, "DELIVERED");
    assert.equal(orderDetails.total, 325);
    assert.deepEqual(orderDetails.items, [
      {
        menu_item_id: menuItemId,
        name: "Test meal",
        quantity: 1,
        unit_price_cents: 325,
      },
    ]);

    const otherCustomerOrder = await app.inject({
      method: "GET",
      url: `/api/orders/${orderId}`,
      headers: { authorization: `Bearer ${otherCustomerToken}` },
    });
    assert.equal(otherCustomerOrder.statusCode, 403);
  });

  it("allows customer cancellation while placed and restaurant cancellation before pickup", async () => {
    const customerCancelledOrderId = await createTestOrder();
    assert.equal(
      (
        await updateStatusRequest(
          customerCancelledOrderId,
          "CANCELLED",
          customerToken,
        )
      ).statusCode,
      200,
    );

    const restaurantCancelledOrderId = await createTestOrder();
    await pool.query(
      "UPDATE orders SET payment_status = 'SUCCEEDED' WHERE id = $1",
      [restaurantCancelledOrderId],
    );
    assert.equal(
      (
        await updateStatusRequest(
          restaurantCancelledOrderId,
          "ACCEPTED",
          restaurantToken,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await updateStatusRequest(
          restaurantCancelledOrderId,
          "CANCELLED",
          restaurantToken,
        )
      ).statusCode,
      200,
    );

    const adminCancelledOrderId = await createTestOrder();
    assert.equal(
      (
        await updateStatusRequest(
          adminCancelledOrderId,
          "CANCELLED",
          adminToken,
        )
      ).statusCode,
      200,
    );
  });
});
