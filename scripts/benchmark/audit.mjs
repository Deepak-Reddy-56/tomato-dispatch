import { delta, parseRedisInfo, summarize } from "./metrics.mjs";

const pgKeys = ["xact_commit", "xact_rollback", "blks_read", "blks_hit", "tup_inserted", "tup_updated", "deadlocks", "temp_bytes"];
const redisKeys = ["total_commands_processed", "keyspace_hits", "keyspace_misses", "expired_keys", "evicted_keys"];

export async function datastoreSnapshot(pool, redis) {
  const [{ rows: [pg] }, rawRedis] = await Promise.all([
    pool.query(`SELECT xact_commit,xact_rollback,blks_read,blks_hit,tup_inserted,tup_updated,deadlocks,temp_bytes,
      pg_database_size(current_database()) AS database_bytes FROM pg_stat_database WHERE datname=current_database()`),
    redis.info(),
  ]);
  return { pg, redis: parseRedisInfo(rawRedis) };
}

export function datastoreReport(before, after) {
  return {
    postgres_delta: delta(before.pg, after.pg, [...pgKeys, "database_bytes"]),
    redis_delta: delta(before.redis, after.redis, redisKeys),
    redis_used_memory_bytes_after: Number(after.redis.used_memory),
  };
}

// Compare accepted history with final persisted order state, not just the
// simulator's counters. Measure reservation and assignment intervals together.
export async function auditOrders(pool, customerIds, mode) {
  const { rows: [counts] } = await pool.query(`
    WITH scope AS (SELECT * FROM orders WHERE customer_id=ANY($1::uuid[])),
    accepted AS (SELECT f.order_id, f.rider_id FROM dispatch_offers f JOIN scope o ON o.id=f.order_id WHERE f.status='ACCEPTED')
    SELECT (SELECT count(*)::int FROM scope) AS orders,
           (SELECT count(*)::int FROM scope WHERE payment_status='SUCCEEDED') AS paid,
           (SELECT count(*)::int FROM scope WHERE status='DELIVERED') AS delivered,
           (SELECT count(*)::int FROM scope WHERE assigned_rider_id IS NOT NULL) AS assigned,
           (SELECT count(*)::int FROM accepted) AS accepted_offers,
           (SELECT count(*)::int FROM accepted) - (SELECT count(DISTINCT order_id)::int FROM accepted) AS duplicate_assignments,
           (SELECT count(*)::int FROM accepted a JOIN scope o ON o.id=a.order_id
             WHERE o.assigned_rider_id IS DISTINCT FROM a.rider_id) AS rider_mismatches
  `, [customerIds]);

  if (mode === "creation") return { ...counts, peak_rider_load: null, capacity_violations: null, dispatch_db_ms: null };
  const { rows: [capacity] } = await pool.query(`
    WITH scope AS (SELECT id,status,status_changed_at FROM orders WHERE customer_id=ANY($1::uuid[])),
    reservations AS (
      SELECT f.rider_id, f.created_at AS starts, LEAST(f.expires_at,COALESCE(f.responded_at,clock_timestamp())) AS ends
      FROM dispatch_offers f JOIN scope o ON o.id=f.order_id
      UNION ALL
      SELECT f.rider_id, f.responded_at, CASE WHEN o.status IN ('DELIVERED','CANCELLED')
        THEN o.status_changed_at ELSE clock_timestamp() END
      FROM dispatch_offers f JOIN scope o ON o.id=f.order_id WHERE f.status='ACCEPTED'
    ),
    events AS (
      SELECT rider_id,starts AS at,1 AS change FROM reservations WHERE ends>starts
      UNION ALL
      SELECT rider_id,ends AS at,-1 AS change FROM reservations WHERE ends>starts
    ),
    grouped AS (SELECT rider_id,at,sum(change) AS change FROM events GROUP BY rider_id,at),
    loads AS (SELECT rider_id,sum(change) OVER (PARTITION BY rider_id ORDER BY at) AS load FROM grouped),
    peaks AS (SELECT rider_id,max(load) AS peak FROM loads GROUP BY rider_id)
    SELECT COALESCE(max(peak),0)::int AS peak_rider_load,
      count(*) FILTER (WHERE peak>r.capacity)::int AS capacity_violations
    FROM peaks JOIN riders r ON r.actor_id=peaks.rider_id
  `, [customerIds]);
  const { rows: times } = await pool.query(`
    SELECT GREATEST(0,extract(epoch FROM (min(f.created_at)-q.created_at))*1000)::float8 AS first_offer_ms,
           GREATEST(0,extract(epoch FROM (min(f.responded_at) FILTER (WHERE f.status='ACCEPTED')-q.created_at))*1000)::float8 AS accepted_ms
    FROM orders o JOIN dispatch_outbox q ON q.order_id=o.id JOIN dispatch_offers f ON f.order_id=o.id
    WHERE o.customer_id=ANY($1::uuid[])
    GROUP BY o.id,q.created_at
  `, [customerIds]);
  return { ...counts, ...capacity, dispatch_db_ms: {
    ready_to_first_offer: summarize(times.map(row => row.first_offer_ms).filter(Number.isFinite)),
    ready_to_accept: summarize(times.map(row => row.accepted_ms).filter(Number.isFinite)),
  } };
}

export async function cleanup(pool, redis, actors) {
  const ids = actors.riders.map(rider => rider.id);
  if (ids.length) {
    await redis.multi().zRem("riders:locations", ids).zRem("riders:last-seen", ids)
      .del(ids.map(id => `riders:online:${id}`)).exec();
  }
  const customers = actors.customers.map(actor => actor.id);
  const restaurants = actors.restaurants.map(actor => actor.id);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM payment_events WHERE order_id IN (SELECT id FROM orders WHERE customer_id=ANY($1::uuid[]))", [customers]);
    await client.query("DELETE FROM orders WHERE customer_id=ANY($1::uuid[])", [customers]);
    await client.query("DELETE FROM menu_items WHERE restaurant_id=ANY($1::uuid[])", [restaurants]);
    await client.query("DELETE FROM actors WHERE id=ANY($1::uuid[])", [[...ids,...customers,...restaurants]]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
