import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";

process.env.ENABLE_EVAL_HOOKS = "true";

const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");
const { redisClient } = await import("../src/config/redis.js");
const {
  isRiderOnline,
  removeRiderLocations,
} = await import("../src/modules/riders/riderLocationService.js");

type App = Awaited<ReturnType<typeof buildApp>>;
let app: App;
let createdActorIds: string[] = [];
let createdRiderIds: string[] = [];

before(async () => {
  app = await buildApp();
});

after(async () => {
  await removeRiderLocations(createdRiderIds);
  if (app) {
    await app.close();
  }
  if (createdActorIds.length > 0) {
    await pool.query("DELETE FROM menu_items WHERE restaurant_id = ANY($1::uuid[])", [createdActorIds]);
    await pool.query("DELETE FROM actors WHERE id = ANY($1::uuid[])", [
      createdActorIds,
    ]);
  }
  await pool.end();
});

describe("POST /api/eval/actors", () => {
  it("creates actors transactionally and returns role tokens with seeded rider locations", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/eval/actors",
      payload: {
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 40.7128, lng: -74.006 },
        rider_capacity: 3,
      },
    });

    assert.equal(response.statusCode, 200);
    const body = response.json<{
      riders: Array<{ id: string; token: string; capacity: number }>;
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    }>();
    assert.equal(body.riders.length, 2);
    assert.equal(body.restaurants.length, 1);
    assert.equal(body.customers.length, 1);
    assert.ok(body.riders.every((rider) => rider.capacity === 3));
    assert.equal(app.jwt.verify(body.riders[0].token).role, "rider");
    assert.equal(app.jwt.verify(body.restaurants[0].token).role, "restaurant");
    assert.equal(app.jwt.verify(body.customers[0].token).role, "customer");

    createdRiderIds = body.riders.map((rider) => rider.id);
    createdActorIds = [
      ...createdRiderIds,
      ...body.restaurants.map((actor) => actor.id),
      ...body.customers.map((actor) => actor.id),
    ];

    const storedRiders = await pool.query(
      "SELECT count(*)::int AS count FROM riders WHERE actor_id = ANY($1::uuid[])",
      [createdRiderIds],
    );
    assert.equal(storedRiders.rows[0].count, 2);
    assert.equal(await isRiderOnline(createdRiderIds[0]), true);
    const seededLocation = (
      await redisClient.geoPos("riders:locations", createdRiderIds[0])
    )[0];
    assert.ok(seededLocation);
    assert.ok(Math.abs(Number(seededLocation.latitude) - 40.7128) < 0.0001);
    assert.ok(Math.abs(Number(seededLocation.longitude) + 74.006) < 0.0001);
  });

  it("rejects malformed actor counts and coordinates", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/eval/actors",
      payload: {
        riders: -1,
        restaurants: 0,
        customers: 0,
        near: { lat: 91, lng: 0 },
        rider_capacity: 2,
      },
    });

    assert.equal(response.statusCode, 400);
  });
});

describe("POST /api/riders/:id/location", () => {
  it("accepts a rider's own coordinates and rejects another rider's path ID", async () => {
    const rider = await createRiderForLocationTest();

    const accepted = await app.inject({
      method: "POST",
      url: `/api/riders/${rider.id}/location`,
      headers: { authorization: `Bearer ${rider.token}` },
      payload: { latitude: 40.8, longitude: -73.9 },
    });
    assert.equal(accepted.statusCode, 204);
    assert.equal(await isRiderOnline(rider.id), true);
    const updatedLocation = (
      await redisClient.geoPos("riders:locations", rider.id)
    )[0];
    assert.ok(updatedLocation);
    assert.ok(Math.abs(Number(updatedLocation.latitude) - 40.8) < 0.0001);
    assert.ok(Math.abs(Number(updatedLocation.longitude) + 73.9) < 0.0001);

    const denied = await app.inject({
      method: "POST",
      url: `/api/riders/${randomUUID()}/location`,
      headers: { authorization: `Bearer ${rider.token}` },
      payload: { latitude: 40.8, longitude: -73.9 },
    });
    assert.equal(denied.statusCode, 403);

    const invalid = await app.inject({
      method: "POST",
      url: `/api/riders/${rider.id}/location`,
      headers: { authorization: `Bearer ${rider.token}` },
      payload: { latitude: 91, longitude: -73.9 },
    });
    assert.equal(invalid.statusCode, 400);
  });
});

async function createRiderForLocationTest(): Promise<{
  id: string;
  token: string;
}> {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 1,
      restaurants: 0,
      customers: 0,
      near: { lat: 40.7128, lng: -74.006 },
      rider_capacity: 2,
    },
  });
  assert.equal(response.statusCode, 200);
  const rider = response.json<{ riders: Array<{ id: string; token: string }> }>()
    .riders[0];
  createdRiderIds.push(rider.id);
  createdActorIds.push(rider.id);
  return rider;
}
