import type { PoolClient } from "pg";
import { pool, withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";

export const MAX_APPLICATION_RIDER_CAPACITY = 10;

// All reservations, acceptances and capacity changes use the same rider row
// lock. No order locks are acquired here (the dispatch lock order stays intact).
const loadColumns = `(SELECT count(*)::int FROM orders WHERE assigned_rider_id=$1
         AND status IN ('READY','PICKED_UP')) AS active,
       (SELECT count(*)::int FROM dispatch_offers WHERE rider_id=$1
         AND status='PENDING' AND expires_at>clock_timestamp()) AS reserved`;

export async function riderLoad(client: PoolClient, riderId: string) {
  const result = await client.query<{ active: number; reserved: number }>(
    `SELECT ${loadColumns}`, [riderId],
  );
  return result.rows[0];
}

export async function riderCapacity(riderId: string, requested?: number) {
  if (requested === undefined) {
    // Read-only polling should not contend with the dispatch worker; the
    // capacity and both counts share a single PostgreSQL statement snapshot.
    const { rows: [row] } = await pool.query<{ capacity: number; active: number; reserved: number }>(
      `SELECT capacity, ${loadColumns} FROM riders WHERE actor_id=$1`, [riderId],
    );
    if (!row) throw Errors.notFound("Rider");
    return { ...row, available: Math.max(0, row.capacity - row.active - row.reserved) };
  }
  return withTransaction(async client => {
    const result = await client.query<{ capacity: number }>(
      "SELECT capacity FROM riders WHERE actor_id=$1 FOR UPDATE", [riderId],
    );
    if (!result.rows[0]) throw Errors.notFound("Rider");
    const load = await riderLoad(client, riderId);
    const capacity = requested;
    if (capacity < load.active + load.reserved) {
      throw Errors.conflict("CAPACITY_BELOW_LOAD", "Capacity cannot be lower than active deliveries and pending offers");
    }
    await client.query("UPDATE riders SET capacity=$2 WHERE actor_id=$1", [riderId, capacity]);
    return { capacity, ...load, available: Math.max(0, capacity - load.active - load.reserved) };
  });
}
