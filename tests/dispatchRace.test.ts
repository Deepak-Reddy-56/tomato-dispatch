import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, it } from "node:test";

process.env.ENABLE_EVAL_HOOKS = "true";
const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/config/database.js");
const { dispatchReadyOrder } = await import("../src/modules/dispatch/dispatchOfferService.js");
const { removeRiderLocations } = await import("../src/modules/riders/riderLocationService.js");
const { changeOrderStatus } = await import("../src/modules/orders/orderService.js");
const { classifyDelay } = await import("../src/modules/support/delayPolicy.js");

type Actor = { id: string; token: string };
type Offer = { offer_id: string; order_id: string };
let app: Awaited<ReturnType<typeof buildApp>>;
let actors: { riders: Actor[]; customers: Actor[]; restaurants: Actor[] };
const orderIds: string[] = [];
const auth = (actor: Actor) => ({ authorization: `Bearer ${actor.token}` });

before(async () => {
  app = await buildApp({ logger: false });
  const response = await app.inject({
    method: "POST", url: "/api/eval/actors",
    payload: { riders: 2, restaurants: 1, customers: 2, near: { lat: 25, lng: 35 }, rider_capacity: 1 },
  });
  assert.equal(response.statusCode, 200, response.body);
  actors = response.json();
  for (let i = 0; i < 3; i++) {
    const { rows: [order] } = await pool.query<{ id: string }>(
      `INSERT INTO orders (customer_id, restaurant_id, delivery_latitude, delivery_longitude,
        total_cents, idempotency_key, payment_status)
       VALUES ($1,$2,25.02,35.01,500,$3,'SUCCEEDED') RETURNING id`,
      [actors.customers[0].id, actors.restaurants[0].id, randomUUID()],
    );
    orderIds.push(order.id);
    const restaurant = { sub: actors.restaurants[0].id, role: "restaurant" } as const;
    await changeOrderStatus(order.id, "ACCEPTED", restaurant);
    await changeOrderStatus(order.id, "READY", restaurant);
  }
});

after(async () => {
  if (actors) {
    await removeRiderLocations(actors.riders.map(rider => rider.id));
    await pool.query("DELETE FROM orders WHERE id = ANY($1::uuid[])", [orderIds]);
    await pool.query("DELETE FROM menu_items WHERE restaurant_id = $1", [actors.restaurants[0].id]);
    await pool.query("DELETE FROM actors WHERE id = ANY($1::uuid[])", [
      [...actors.riders, ...actors.customers, ...actors.restaurants].map(actor => actor.id),
    ]);
  }
  await app?.close();
  await pool.end();
});

async function offers(rider: Actor): Promise<Offer[]> {
  const response = await app.inject({ method: "GET", url: `/api/riders/${rider.id}/offers`, headers: auth(rider) });
  assert.equal(response.statusCode, 200);
  return response.json().offers;
}

function accept(rider: Actor, offer: Offer) {
  return app.inject({ method: "POST", url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, headers: auth(rider) });
}

it("reserves capacity under overlapping dispatch, rejects late accepts and releases capacity", async () => {
  // Many overlapping worker attempts for the same orders.
  for (let i = 0; i < 3; i++) {
    await pool.query("UPDATE dispatch_outbox SET next_attempt_at = now() WHERE order_id = ANY($1::uuid[])", [orderIds]);
    await Promise.all(orderIds.flatMap(id => [dispatchReadyOrder(id), dispatchReadyOrder(id)]));
  }
  const [first, second] = await Promise.all(actors.riders.map(offers));
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.notEqual(first[0].order_id, second[0].order_id);
  const timing = await pool.query<{ ttl: number }>(
    "SELECT extract(epoch FROM (expires_at-created_at))::float8 AS ttl FROM dispatch_offers WHERE id=ANY($1::uuid[])",
    [[first[0].offer_id, second[0].offer_id]],
  );
  assert.deepEqual(timing.rows.map(row => row.ttl), [30, 30]);

  const [a, b] = await actors.riders;
  const accepted = await Promise.all([accept(a, first[0]), accept(a, first[0])]);
  assert.deepEqual(accepted.map(result => result.statusCode), [200, 200]);
  await pool.query("UPDATE dispatch_offers SET expires_at = now() - interval '1 second' WHERE id = $1", [second[0].offer_id]);
  assert.equal((await accept(b, second[0])).statusCode, 409);

  // Release b's expired reservation and offer the remaining unassigned order.
  const remaining = orderIds.find(id => id !== first[0].order_id && id !== second[0].order_id)!;
  await pool.query("UPDATE dispatch_outbox SET next_attempt_at = now() WHERE order_id = $1", [remaining]);
  assert.equal(await dispatchReadyOrder(remaining), true);
  const replacement = (await offers(b))[0];
  assert.equal(replacement.order_id, remaining);
  assert.equal((await accept(b, replacement)).statusCode, 200);

  const assignments = await pool.query<{ assigned_rider_id: string; count: number }>(
    "SELECT assigned_rider_id, count(*)::int FROM orders WHERE id = ANY($1::uuid[]) AND assigned_rider_id IS NOT NULL GROUP BY assigned_rider_id",
    [orderIds],
  );
  assert.equal(assignments.rows.length, 2);
  assert.ok(assignments.rows.every(row => row.count === 1));

  const response = await app.inject({
    method: "POST", url: "/api/support/ask", headers: auth(actors.customers[0]),
    payload: { order_id: first[0].order_id, question: "Where is my order?" },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().status, "READY");
  assert.equal(response.json().tool, "get_order_status");
  assert.ok(Number.isFinite(response.json().eta_minutes));
  const forbidden = await app.inject({
    method: "POST", url: "/api/support/ask", headers: auth(actors.customers[1]),
    payload: { order_id: first[0].order_id, question: "Where is my order?" },
  });
  assert.equal(forbidden.statusCode, 403);
  const late = await app.inject({
    method: "POST", url: "/api/support/ask", headers: auth(actors.customers[0]),
    payload: { order_id: second[0].order_id, question: "Why is it late?" },
  });
  assert.equal(late.statusCode, 200);
  assert.equal(late.json().delay_reason, "WAITING_FOR_RIDER");

  await changeOrderStatus(first[0].order_id, "PICKED_UP", { sub: a.id, role: "rider" });
  await changeOrderStatus(first[0].order_id, "DELIVERED", { sub: a.id, role: "rider" });
  assert.equal(await dispatchReadyOrder(second[0].order_id), true);
  assert.equal((await offers(a))[0].order_id, second[0].order_id);
});

it("classifies a delay based on recorded stage age", () => {
  const now = Date.now();
  const delay = classifyDelay(
    { status: "READY", payment_status: "SUCCEEDED", status_changed_at: new Date(now - 200_000) },
    { eta_status: "unassigned", assigned_rider_id: null, rider_location: null }, now,
  );
  assert.equal(delay.code, "WAITING_FOR_RIDER");
  assert.equal(delay.is_delayed, true);
});
