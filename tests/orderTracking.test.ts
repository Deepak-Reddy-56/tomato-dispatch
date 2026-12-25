import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, before, it } from "node:test";

const routingServer = createServer((_request, response) => {
  const isDeliveryLeg = (_request.url ?? "").includes("40.7228");
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      code: "Ok",
      routes: [
        {
          duration: isDeliveryLeg ? 600 : 120,
          distance: isDeliveryLeg ? 4_000 : 800,
        },
      ],
    }),
  );
});
await new Promise<void>((resolve, reject) => {
  routingServer.once("error", reject);
  routingServer.listen(0, "127.0.0.1", resolve);
});
const routingAddress = routingServer.address();
assert.ok(routingAddress && typeof routingAddress !== "string");
process.env.ROUTING_BASE_URL = `http://127.0.0.1:${routingAddress.port}`;

const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");
const {
  removeRiderLocations,
  updateRiderLocations,
} = await import("../src/modules/riders/riderLocationService.js");
const { changeOrderStatus } = await import("../src/modules/orders/orderService.js");

const customerId = randomUUID();
const otherCustomerId = randomUUID();
const restaurantId = randomUUID();
const riderId = randomUUID();
let orderId: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let customerToken: string;
let otherCustomerToken: string;

before(async () => {
  app = await buildApp();
  await pool.query(
    `INSERT INTO actors (id, role)
     VALUES ($1, 'customer'), ($2, 'customer'),
            ($3, 'restaurant'), ($4, 'rider')`,
    [customerId, otherCustomerId, restaurantId, riderId],
  );
  await pool.query("INSERT INTO riders (actor_id, capacity) VALUES ($1, 1)", [
    riderId,
  ]);
  await pool.query(
    `INSERT INTO restaurant_locations (restaurant_id, latitude, longitude)
     VALUES ($1, 40.7128, -74.006)`,
    [restaurantId],
  );
  const result = await pool.query<{ id: string }>(
    `INSERT INTO orders
       (customer_id, restaurant_id, assigned_rider_id, status,
        delivery_latitude, delivery_longitude, total_cents, idempotency_key,
        payment_status)
     VALUES ($1, $2, $3, 'READY', 40.7228, -74.006, 500, $4, 'SUCCEEDED')
     RETURNING id`,
    [customerId, restaurantId, riderId, randomUUID()],
  );
  orderId = result.rows[0].id;
  await updateRiderLocations([
    { riderId, latitude: 40.7128, longitude: -74.006 },
  ]);

  customerToken = app.jwt.sign({ sub: customerId, role: "customer" });
  otherCustomerToken = app.jwt.sign({
    sub: otherCustomerId,
    role: "customer",
  });
});

after(async () => {
  await removeRiderLocations([riderId]);
  if (orderId) {
    await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
  }
  await pool.query("DELETE FROM actors WHERE id = ANY($1::uuid[])", [
    [customerId, otherCustomerId, restaurantId, riderId],
  ]);
  if (app) {
    await app.close();
  }
  await pool.end();
  await new Promise<void>((resolve, reject) => {
    routingServer.close((error) => (error ? reject(error) : resolve()));
  });
});

it("authorizes tracking, estimates road-route ETA, and streams updates", async () => {
  const snapshotResponse = await app.inject({
    method: "GET",
    url: `/api/orders/${orderId}/tracking`,
    headers: { authorization: `Bearer ${customerToken}` },
  });
  assert.equal(snapshotResponse.statusCode, 200);
  assert.equal(snapshotResponse.headers["cache-control"], "no-store");
  const snapshot = snapshotResponse.json<{
    order_id: string;
    status: string;
    rider_location: { latitude: number; longitude: number } | null;
    eta_minutes: number | null;
    eta_status: string;
    eta_breakdown: {
      rider_to_pickup_seconds: number | null;
      pickup_handoff_seconds: number | null;
      pickup_to_customer_seconds: number;
    } | null;
  }>();
  assert.equal(snapshot.order_id, orderId);
  assert.equal(snapshot.status, "READY");
  assertLocationMatches(snapshot.rider_location, 40.7128, -74.006);
  assert.equal(snapshot.eta_minutes, 12);
  assert.equal(snapshot.eta_status, "estimated");
  assert.deepEqual(snapshot.eta_breakdown, {
    rider_to_pickup_seconds: 120,
    pickup_handoff_seconds: null,
    pickup_to_customer_seconds: 600,
  });

  const unauthorized = await app.inject({
    method: "GET",
    url: `/api/orders/${orderId}/tracking`,
    headers: { authorization: `Bearer ${otherCustomerToken}` },
  });
  assert.equal(unauthorized.statusCode, 403);

  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  const streamResponse = await fetch(
    `${baseUrl}/api/orders/${orderId}/track`,
    { headers: { authorization: `Bearer ${customerToken}` } },
  );
  assert.equal(streamResponse.status, 200);
  assert.match(streamResponse.headers.get("cache-control") ?? "", /no-store/);
  assert.match(streamResponse.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = streamResponse.body?.getReader();
  assert.ok(reader);

  const initialEvent = await readTrackingEvent(reader);
  assert.equal(initialEvent.order_id, orderId);
  assert.equal(initialEvent.status, "READY");
  assertLocationMatches(initialEvent.rider_location, 40.7128, -74.006);

  await changeOrderStatus(orderId, "PICKED_UP", {
    sub: riderId,
    role: "rider",
  });
  const statusEvent = await readTrackingEvent(reader);
  assert.equal(statusEvent.status, "PICKED_UP");
  assert.equal(statusEvent.eta_minutes, 10);
  assert.equal(statusEvent.eta_status, "estimated");

  await updateRiderLocations([
    { riderId, latitude: 40.7135, longitude: -74.0055 },
  ]);
  const locationEvent = await readTrackingEvent(reader);
  assertLocationMatches(locationEvent.rider_location, 40.7135, -74.0055);

  await reader.cancel();
});

async function readTrackingEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<{
  order_id: string;
  status: string;
  rider_location: { latitude: number; longitude: number } | null;
  eta_minutes: number | null;
  eta_status: string;
}> {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    buffer += decoder.decode(value, { stream: true });
    const eventEnd = buffer.indexOf("\n\n");
    if (eventEnd < 0) {
      continue;
    }

    const event = buffer.slice(0, eventEnd);
    const data = event
      .split("\n")
      .find((line) => line.startsWith("data: "));
    assert.ok(data);
    return JSON.parse(data.slice("data: ".length)) as {
      order_id: string;
      status: string;
      rider_location: { latitude: number; longitude: number } | null;
      eta_minutes: number | null;
      eta_status: string;
    };
  }
}

function assertLocationMatches(
  location: { latitude: number; longitude: number } | null,
  latitude: number,
  longitude: number,
): void {
  assert.ok(location);
  assert.ok(Math.abs(location.latitude - latitude) < 0.0001);
  assert.ok(Math.abs(location.longitude - longitude) < 0.0001);
}
