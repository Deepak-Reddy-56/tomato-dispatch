import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { withTransaction } from "../../config/database.js";
import { updateRiderLocations } from "../riders/riderLocationService.js";
import type { EvalActorsInput } from "./evalSchema.js";

type ActorRole = "rider" | "restaurant" | "customer";

function createToken(
  app: FastifyInstance,
  actorId: string,
  role: ActorRole,
): string {
  return app.jwt.sign({ sub: actorId, role }, { expiresIn: "1h" });
}

async function insertActors(
  client: PoolClient,
  actorIds: string[],
  role: ActorRole,
): Promise<void> {
  if (actorIds.length === 0) {
    return;
  }

  await client.query(
    `INSERT INTO actors (id, role)
     SELECT actor_id, $2
     FROM UNNEST($1::uuid[]) AS actor_ids(actor_id)`,
    [actorIds, role],
  );
}

export async function createEvalActors(
  app: FastifyInstance,
  input: EvalActorsInput,
) {
  const riderIds = Array.from({ length: input.riders }, () => randomUUID());
  const restaurantIds = Array.from(
    { length: input.restaurants },
    () => randomUUID(),
  );
  const customerIds = Array.from(
    { length: input.customers },
    () => randomUUID(),
  );

  const actors = await withTransaction(async (client) => {
    await insertActors(client, riderIds, "rider");
    await insertActors(client, restaurantIds, "restaurant");
    await insertActors(client, customerIds, "customer");

    if (restaurantIds.length > 0) {
      await client.query(
        `INSERT INTO restaurant_locations (restaurant_id, latitude, longitude)
         SELECT restaurant_id, $2, $3
         FROM UNNEST($1::uuid[]) AS restaurant_ids(restaurant_id)`,
        [restaurantIds, input.near.latitude, input.near.longitude],
      );
      await client.query(
        `INSERT INTO menu_items (id, restaurant_id, name, price_cents)
         SELECT gen_random_uuid(), restaurant_id, 'Evaluation meal', 500
         FROM UNNEST($1::uuid[]) AS restaurant_ids(restaurant_id)`,
        [restaurantIds],
      );
    }

    if (riderIds.length > 0) {
      await client.query(
        `INSERT INTO riders (actor_id, capacity)
         SELECT actor_id, $2
         FROM UNNEST($1::uuid[]) AS rider_ids(actor_id)`,
        [riderIds, input.rider_capacity],
      );
    }

    return {
      riders: riderIds.map((id) => ({
        id,
        token: createToken(app, id, "rider"),
        capacity: input.rider_capacity,
      })),
      restaurants: restaurantIds.map((id) => ({
        id,
        token: createToken(app, id, "restaurant"),
      })),
      customers: customerIds.map((id) => ({
        id,
        token: createToken(app, id, "customer"),
      })),
    };
  });
  await updateRiderLocations(riderIds.map(riderId => ({ riderId, ...input.near })));
  return actors;
}
