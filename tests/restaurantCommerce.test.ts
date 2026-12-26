import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { HTTPMethods } from "fastify";

process.env.NODE_ENV = "test";
process.env.ENABLE_EVAL_HOOKS = "true";
process.env.DEPLOYMENT_PROFILE = "evaluation";
process.env.JWT_SECRET = "commerce-test-fixture-secret-not-for-deployment";
process.env.WEBHOOK_SECRET = "whsec_aiopen_r2_test";
process.env.APP_PUBLIC_ORIGIN = "http://localhost:3000";

const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/config/database.js");
const { provisionAccount } = await import("../src/modules/accounts/accountService.js");
const { createSession } = await import("../src/modules/accounts/sessionService.js");
const actors: string[] = [];
let app: Awaited<ReturnType<typeof buildApp>>;

before(async () => { app = await buildApp({ logger: false }); });
after(async () => {
  if (app) await app.close();
  await pool.query("DELETE FROM payment_events WHERE order_id IN (SELECT id FROM orders WHERE customer_id=ANY($1::uuid[]))", [actors]);
  await pool.query("DELETE FROM orders WHERE customer_id=ANY($1::uuid[])", [actors]);
  await pool.query("DELETE FROM menu_items WHERE restaurant_id=ANY($1::uuid[])", [actors]);
  await pool.query("DELETE FROM actors WHERE id=ANY($1::uuid[])", [actors]);
  await pool.end();
});

async function actor(role: "customer" | "restaurant") {
  const account = await provisionAccount({
    email: randomUUID()+"@example.test", password: "disposable-"+randomUUID(),
    display_name: "Commerce fixture " + role, role,
  });
  actors.push(account.id);
  const session = await createSession(account);
  return { id: account.id, token: app.jwt.sign({ sub: account.id, role, sid: session.sid }, { expiresIn: "5m" }) };
}

async function request(method: HTTPMethods, url: string, token: string, payload?: object, expected = 200, extraHeaders: Record<string,string> = {}) {
  const response = await app.inject({
    method, url, payload,
    headers: { authorization: "Bearer "+token, origin: "http://localhost:3000", ...extraHeaders },
  });
  assert.equal(response.statusCode, expected, method+" "+url+": "+response.body);
  return response.body ? response.json() : null;
}

test("catalog promotions are tenant-scoped, immutable at checkout and reflected in aggregate sales", async () => {
  const a = await actor("restaurant"), b = await actor("restaurant"), customer = await actor("customer");
  const getAnalytics = (token: string, query = "") => request("GET", "/api/portal/restaurant/analytics"+query, token);
  const item = await request("POST", "/api/portal/menu", a.token, { name: "Discount bowl", price_cents: 1001 }, 201);
  const otherItem = await request("POST", "/api/portal/menu", b.token, { name: "Other kitchen", price_cents: 2000 }, 201);
  const promo = "/api/portal/menu/"+item.id+"/promotion";
  const set = { discount_percent: 20, duration_hours: 24 };
  await request("PUT", promo, b.token, set, 404);
  await request("PUT", promo, customer.token, set, 403);
  await request("PUT", promo, a.token, { ...set, discount_percent: 51 }, 400);
  await request("PUT", promo, a.token, { ...set, duration_hours: 169 }, 400);
  const published = await request("PUT", promo, a.token, set);
  assert.equal(published.price_cents, 801);
  assert.equal(published.base_price_cents, 1001);
  assert.equal(published.promotion.savings_cents, 200);
  const getDeals = async () => (await request("GET", "/api/portal/deals?limit=50", customer.token)).deals;
  const contains = (deals: { id: string }[]) => deals.some(deal => deal.id === item.id);
  assert.equal(contains(await getDeals()), false, "no pickup point yet");
  for (const restaurant of [a,b]) {
    await request("PUT", "/api/restaurants/"+restaurant.id+"/location", restaurant.token,
      { latitude: 12.9, longitude: 77.6 }, 204);
  }
  assert.equal(contains(await getDeals()), true);
  const menu = await request("GET", "/api/restaurants/"+a.id+"/menu", customer.token);
  assert.equal(menu.items.find((i: { id: string }) => i.id === item.id).price_cents, 801);
  const body = (restaurant: string, itemId: string, quantity: number) => ({
    restaurant_id: restaurant, delivery_location: { latitude: 12.91, longitude: 77.61 },
    items: [{ menu_item_id: itemId, quantity }],
  });
  const orderRequest = body(a.id, item.id, 2);
  const key = randomUUID();
  const place = (payload: object, idempotency = randomUUID()) =>
    request("POST", "/api/orders", customer.token, payload, 201, { "idempotency-key": idempotency });
  const order = await place(orderRequest, key);
  assert.equal(order.total, 1602);
  const line = (await pool.query("SELECT base_unit_price_cents,unit_price_cents FROM order_items WHERE order_id=$1", [order.id])).rows[0];
  assert.deepEqual(line, { base_unit_price_cents: 1001, unit_price_cents: 801 });
  await request("POST", "/api/portal/orders/"+order.id+"/mock-payment", customer.token, {});
  // This test isolates reporting from the dispatch state machine. The browser
  // smoke separately exercises the real paid order through customer handoff.
  await pool.query("UPDATE orders SET status='DELIVERED' WHERE id=$1", [order.id]);
  await pool.query("UPDATE menu_items SET discount_ends_at=now()-interval '1 second' WHERE id=$1", [item.id]);
  assert.equal(contains(await getDeals()), false);
  assert.deepEqual(await place(orderRequest, key), { ...order, status: "DELIVERED" });
  const full = await place(orderRequest);
  assert.equal(full.total, 2002);
  await request("POST", "/api/portal/orders/"+full.id+"/mock-payment", customer.token, {});
  const cancelled = await place(body(a.id, item.id, 1));
  await pool.query("UPDATE orders SET status='CANCELLED' WHERE id=$1", [cancelled.id]);
  await request("DELETE", promo, a.token);
  const foreign = await place(body(b.id, otherItem.id, 1));
  await request("POST", "/api/portal/orders/"+foreign.id+"/mock-payment", customer.token, {});
  await pool.query("UPDATE orders SET status='DELIVERED' WHERE id=$1", [foreign.id]);
  const historical = await place(body(a.id, item.id, 1));
  await request("POST", "/api/portal/orders/"+historical.id+"/mock-payment", customer.token, {});
  await pool.query("UPDATE orders SET status='DELIVERED',created_at=now()-interval '10 days' WHERE id=$1", [historical.id]);

  await request("GET", "/api/portal/restaurant/analytics", customer.token, undefined, 403);
  await request("GET", "/api/portal/restaurant/analytics?days=365", a.token, undefined, 400);
  await request("GET", "/api/portal/restaurant/analytics?restaurant_id="+b.id, a.token, undefined, 400);
  const data = await getAnalytics(a.token);
  assert.equal(data.timezone, "Asia/Kolkata");
  assert.deepEqual(data.summary, {
    placed_orders: 3, cancelled_orders: 1, completed_orders: 1,
    revenue_cents: 1602, average_order_cents: 1602, discount_cents: 400,
  });
  assert.equal(data.daily.length, 7);
  assert.equal(data.hourly.length, 24);
  assert.equal(data.daily.reduce((sum: number, row: { revenue_cents: number }) => sum+row.revenue_cents, 0), 1602);
  assert.deepEqual(data.top_items, [{ menu_item_id: item.id, name: "Discount bowl", quantity: 2, revenue_cents: 1602, discount_cents: 400 }]);
  assert.equal(JSON.stringify(data).includes(customer.id), false);
  assert.equal((await getAnalytics(b.token)).summary.revenue_cents, 2000);
  const wider = await getAnalytics(a.token, "?days=30");
  assert.equal(wider.daily.length, 30);
  assert.equal(wider.summary.revenue_cents, 2603);
});
