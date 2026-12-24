import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { pool } from "../src/config/database.js";
import { env } from "../src/config/env.js";
import { buildApp } from "../src/app.js";
import { createOrder } from "../src/modules/orders/orderService.js";
import { verifyPaymentSignature } from "../src/modules/payments/paymentService.js";

const customerId = randomUUID();
const restaurantId = randomUUID();
const menuItemId = randomUUID();
const idempotencyKey = randomUUID();
let app: Awaited<ReturnType<typeof buildApp>>;
let orderId: string;

function signBody(rawBody: string, timestamp = Math.floor(Date.now() / 1000)) {
  const timestampText = String(timestamp);
  const signature = createHmac("sha256", env.WEBHOOK_SECRET)
    .update(`${timestampText}.${rawBody}`)
    .digest("hex");
  return `t=${timestampText},v1=${signature}`;
}

async function sendWebhook(rawBody: string, signature: string) {
  return app.inject({
    method: "POST",
    url: "/api/payments/webhook",
    headers: {
      "content-type": "application/json",
      "x-signature": signature,
    },
    payload: rawBody,
  });
}

before(async () => {
  await pool.query(
    `INSERT INTO actors (id, role)
     VALUES ($1, 'customer'), ($2, 'restaurant')`,
    [customerId, restaurantId],
  );
  await pool.query(
    `INSERT INTO menu_items (id, restaurant_id, name, price_cents)
     VALUES ($1, $2, 'Webhook test meal', 325)`,
    [menuItemId, restaurantId],
  );

  const order = await createOrder(
    {
      restaurant_id: restaurantId,
      delivery_location: { latitude: 40.72, longitude: -74.01 },
      items: [{ menu_item_id: menuItemId, quantity: 2 }],
    },
    customerId,
    idempotencyKey,
  );
  orderId = order.id;
  app = await buildApp();
});

after(async () => {
  if (app) {
    await app.close();
  }
  await pool.query("DELETE FROM payment_events WHERE order_id = $1", [orderId]);
  await pool.query("DELETE FROM orders WHERE customer_id = $1", [customerId]);
  await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
  await pool.query(
    "DELETE FROM actors WHERE id = ANY($1::uuid[])",
    [[customerId, restaurantId]],
  );
  await pool.end();
});

describe("POST /api/payments/webhook", () => {
  it("rejects a signature with an expired timestamp", () => {
    const rawBody = Buffer.from("{}");
    const expiredTimestamp = Math.floor(Date.now() / 1000) - 301;
    const signature = signBody(rawBody.toString(), expiredTimestamp);

    assert.throws(
      () =>
        verifyPaymentSignature(
          signature,
          rawBody,
          Date.now(),
        ),
      { code: "UNAUTHORIZED" },
    );
  });

  it("validates the raw-body signature and processes a payment event once", async () => {
    const event = {
      id: randomUUID(),
      type: "payment.succeeded",
      data: { order_id: orderId, amount: 650 },
    };
    const rawBody = JSON.stringify(event);
    const signature = signBody(rawBody);

    const invalidSignatureResponse = await sendWebhook(
      rawBody,
      `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}`,
    );
    assert.equal(invalidSignatureResponse.statusCode, 401);

    const firstResponse = await sendWebhook(rawBody, signature);
    assert.equal(firstResponse.statusCode, 200);
    assert.deepEqual(firstResponse.json(), { received: true, duplicate: false });

    const retryResponse = await sendWebhook(rawBody, signature);
    assert.equal(retryResponse.statusCode, 200);
    assert.deepEqual(retryResponse.json(), { received: true, duplicate: true });

    const storedOrder = await pool.query(
      "SELECT payment_status FROM orders WHERE id = $1",
      [orderId],
    );
    const storedEvents = await pool.query(
      "SELECT count(*)::int AS count FROM payment_events WHERE event_id = $1",
      [event.id],
    );
    assert.equal(storedOrder.rows[0].payment_status, "SUCCEEDED");
    assert.equal(storedEvents.rows[0].count, 1);
  });
});
