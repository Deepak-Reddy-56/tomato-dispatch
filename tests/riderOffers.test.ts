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
const { changeOrderStatus } = await import(
  "../src/modules/orders/orderService.js"
);

const customerId = randomUUID();
const restaurantId = randomUUID();
const riderId = randomUUID();
const otherRiderId = randomUUID();
const thirdRiderId = randomUUID();
let orderId: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let riderToken: string;
let otherRiderToken: string;
let thirdRiderToken: string;
let restaurantToken: string;

before(async () => {
  app = await buildApp();
  await pool.query(
    `INSERT INTO actors (id, role)
     VALUES ($1, 'customer'), ($2, 'restaurant'),
            ($3, 'rider'), ($4, 'rider'), ($5, 'rider')`,
    [customerId, restaurantId, riderId, otherRiderId, thirdRiderId],
  );
  await pool.query(
    `INSERT INTO riders (actor_id, capacity)
     VALUES ($1, 1), ($2, 1), ($3, 1)`,
    [riderId, otherRiderId, thirdRiderId],
  );
  await pool.query(
    `INSERT INTO restaurant_locations (restaurant_id, latitude, longitude)
     VALUES ($1, 10, 10)`,
    [restaurantId],
  );
  await updateRiderLocations([
    {
      riderId,
      latitude: 10,
      longitude: 10,
    },
    {
      riderId: otherRiderId,
      latitude: 10.0001,
      longitude: 10.0001,
    },
    {
      riderId: thirdRiderId,
      latitude: 10.0002,
      longitude: 10.0002,
    },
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
  riderToken = app.jwt.sign({ sub: riderId, role: "rider" });
  otherRiderToken = app.jwt.sign({ sub: otherRiderId, role: "rider" });
  thirdRiderToken = app.jwt.sign({ sub: thirdRiderId, role: "rider" });
  restaurantToken = app.jwt.sign({ sub: restaurantId, role: "restaurant" });
});

after(async () => {
  await removeRiderLocations([riderId, otherRiderId, thirdRiderId]);
  if (orderId) {
    await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
  }
  await pool.query("DELETE FROM actors WHERE id = ANY($1::uuid[])", [
    [customerId, restaurantId, riderId, otherRiderId, thirdRiderId],
  ]);
  if (app) {
    await app.close();
  }
  await pool.end();
});

it("offers ready orders to nearby riders and atomically assigns an accepted order", async () => {
  const updatedPickupLocation = await app.inject({
    method: "PUT",
    url: `/api/restaurants/${restaurantId}/location`,
    headers: { authorization: `Bearer ${restaurantToken}` },
    payload: { latitude: 10, longitude: 10 },
  });
  assert.equal(updatedPickupLocation.statusCode, 204);

  const forbiddenPickupLocation = await app.inject({
    method: "PUT",
    url: `/api/restaurants/${randomUUID()}/location`,
    headers: { authorization: `Bearer ${restaurantToken}` },
    payload: { latitude: 10, longitude: 10 },
  });
  assert.equal(forbiddenPickupLocation.statusCode, 403);

  await changeOrderStatus(orderId, "ACCEPTED", {
    sub: restaurantId,
    role: "restaurant",
  });
  await changeOrderStatus(orderId, "READY", {
    sub: restaurantId,
    role: "restaurant",
  });
  const outbox = await pool.query(
    "SELECT 1 FROM dispatch_outbox WHERE order_id = $1",
    [orderId],
  );
  assert.equal(outbox.rowCount, 1);

  assert.equal(await dispatchReadyOrder(orderId), true);

  const offersResponse = await app.inject({
    method: "GET",
    url: `/api/riders/${riderId}/offers`,
    headers: { authorization: `Bearer ${riderToken}` },
  });
  assert.equal(offersResponse.statusCode, 200);
  const offers = offersResponse.json<
    { offers: Array<{ offer_id: string; order_id: string; restaurant_id: string }> }
  >().offers;
  assert.equal(offers.length, 1);
  assert.equal(offers[0].order_id, orderId);
  assert.equal(offers[0].restaurant_id, restaurantId);

  const otherRiderOffers = await app.inject({
    method: "GET",
    url: `/api/riders/${otherRiderId}/offers`,
    headers: { authorization: `Bearer ${otherRiderToken}` },
  });
  assert.deepEqual(otherRiderOffers.json(), { offers: [] });

  const forbiddenOffers = await app.inject({
    method: "GET",
    url: `/api/riders/${riderId}/offers`,
    headers: { authorization: `Bearer ${otherRiderToken}` },
  });
  assert.equal(forbiddenOffers.statusCode, 403);

  const wrongRiderAccept = await app.inject({
    method: "POST",
    url: `/api/riders/${otherRiderId}/offers/${offers[0].offer_id}/accept`,
    headers: { authorization: `Bearer ${otherRiderToken}` },
  });
  assert.equal(wrongRiderAccept.statusCode, 404);

  const declined = await app.inject({
    method: "POST",
    url: `/api/riders/${riderId}/offers/${offers[0].offer_id}/decline`,
    headers: { authorization: `Bearer ${riderToken}` },
  });
  assert.equal(declined.statusCode, 204);
  assert.equal(await dispatchReadyOrder(orderId), true);

  const nextRiderOffersResponse = await app.inject({
    method: "GET",
    url: `/api/riders/${otherRiderId}/offers`,
    headers: { authorization: `Bearer ${otherRiderToken}` },
  });
  const nextRiderOffers = nextRiderOffersResponse.json<
    { offers: Array<{ offer_id: string; order_id: string }> }
  >().offers;
  assert.equal(nextRiderOffers.length, 1);
  assert.equal(nextRiderOffers[0].order_id, orderId);

  await pool.query(
    `UPDATE dispatch_offers
     SET expires_at = now() - interval '1 second'
     WHERE id = $1`,
    [nextRiderOffers[0].offer_id],
  );
  assert.equal(await dispatchReadyOrder(orderId), true);

  const thirdRiderOffersResponse = await app.inject({
    method: "GET",
    url: `/api/riders/${thirdRiderId}/offers`,
    headers: { authorization: `Bearer ${thirdRiderToken}` },
  });
  const thirdRiderOffers = thirdRiderOffersResponse.json<
    { offers: Array<{ offer_id: string; order_id: string }> }
  >().offers;
  assert.equal(thirdRiderOffers.length, 1);
  assert.equal(thirdRiderOffers[0].order_id, orderId);

  const accepted = await app.inject({
    method: "POST",
    url: `/api/riders/${thirdRiderId}/offers/${thirdRiderOffers[0].offer_id}/accept`,
    headers: { authorization: `Bearer ${thirdRiderToken}` },
  });
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(accepted.json(), {
    order_id: orderId,
    assigned_rider_id: thirdRiderId,
  });

  const order = await pool.query<{
    assigned_rider_id: string;
    status: string;
  }>("SELECT assigned_rider_id, status FROM orders WHERE id = $1", [orderId]);
  assert.equal(order.rows[0].assigned_rider_id, thirdRiderId);
  assert.equal(order.rows[0].status, "READY");

  const repeatedAccept = await app.inject({
    method: "POST",
    url: `/api/riders/${thirdRiderId}/offers/${thirdRiderOffers[0].offer_id}/accept`,
    headers: { authorization: `Bearer ${thirdRiderToken}` },
  });
  assert.equal(repeatedAccept.statusCode, 200);
});
