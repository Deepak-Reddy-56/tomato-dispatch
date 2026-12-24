import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, it } from "node:test";

const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");
const { updateRiderLocations, removeRiderLocations } = await import(
  "../src/modules/riders/riderLocationService.js"
);
const { dispatchReadyOrder } = await import(
  "../src/modules/dispatch/dispatchOfferService.js"
);
const { changeOrderStatus } = await import("../src/modules/orders/orderService.js");

const customerId = randomUUID();
const restaurantId = randomUUID();
const riderId = randomUUID();
let orderId: string;
let outboxId: string;
let app: Awaited<ReturnType<typeof buildApp>>;

before(async () => {
  app = await buildApp();
  await pool.query(
    `INSERT INTO actors (id, role)
     VALUES ($1, 'customer'), ($2, 'restaurant'), ($3, 'rider')`,
    [customerId, restaurantId, riderId],
  );
  await pool.query("INSERT INTO riders (actor_id, capacity) VALUES ($1, 1)", [
    riderId,
  ]);
  const order = await pool.query<{ id: string }>(
    `INSERT INTO orders
       (customer_id, restaurant_id, delivery_latitude, delivery_longitude,
        total_cents, idempotency_key, payment_status)
     VALUES ($1, $2, 40.72, -74.01, 500, $3, 'SUCCEEDED')
     RETURNING id`,
    [customerId, restaurantId, randomUUID()],
  );
  orderId = order.rows[0].id;
});

after(async () => {
  await removeRiderLocations([riderId]);
  if (orderId) {
    await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
  }
  await pool.query("DELETE FROM actors WHERE id = ANY($1::uuid[])", [
    [customerId, restaurantId, riderId],
  ]);
  if (app) {
    await app.close();
  }
  await pool.end();
});

it("retries durable dispatch work and does not create duplicate pending offers", async () => {
  await changeOrderStatus(orderId, "ACCEPTED", {
    sub: restaurantId,
    role: "restaurant",
  });
  await changeOrderStatus(orderId, "READY", {
    sub: restaurantId,
    role: "restaurant",
  });

  const queued = await pool.query<{ id: string }>(
    "SELECT id::text FROM dispatch_outbox WHERE order_id = $1",
    [orderId],
  );
  assert.equal(queued.rowCount, 1);
  outboxId = queued.rows[0].id;
  assert.equal(await dispatchReadyOrder(orderId), false);

  const deferred = await pool.query<{ next_attempt_at: Date }>(
    "SELECT next_attempt_at FROM dispatch_outbox WHERE id = $1",
    [outboxId],
  );
  assert.ok(deferred.rows[0].next_attempt_at.getTime() > Date.now());

  await pool.query(
    `INSERT INTO restaurant_locations (restaurant_id, latitude, longitude)
     VALUES ($1, 0, 0)`,
    [restaurantId],
  );
  await updateRiderLocations([
    { riderId, latitude: 0, longitude: 0 },
  ]);
  await pool.query(
    "UPDATE dispatch_outbox SET next_attempt_at = now() WHERE id = $1",
    [outboxId],
  );

  assert.equal(await dispatchReadyOrder(orderId), true);
  assert.equal(await dispatchReadyOrder(orderId), false);
  const offers = await pool.query<{ status: string }>(
    "SELECT status FROM dispatch_offers WHERE order_id = $1",
    [orderId],
  );
  assert.equal(offers.rowCount, 1);
  assert.equal(offers.rows[0].status, "PENDING");
});
