import { pool } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import { orderZone, pressure, surgeRadius, zoneCenter, type DueOrder } from "./surgePolicy.js";

type ZoneSample = { zone: string; demand: number; free_slots: number; pressure: number; search_radius_km: number };
let lastSample: { observed_at: string; zones: ZoneSample[]; due_sample_count: number } | null = null;
export function getSurgeSample() { return lastSample; }

/** Sample oldest due jobs and bounded GEO neighbors once per worker cycle.
 * This is a live pressure estimate, not a demand forecast. Capacity remains
 * authoritative inside reservation transactions. Limit work even in large cities. */
export async function sampleSurge(orders: DueOrder[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const order of orders) {
    const zone = orderZone(order);
    if (zone !== "unknown") counts.set(zone, (counts.get(zone) ?? 0) + 1);
  }
  const ratios = new Map<string, number>();
  const samples: ZoneSample[] = [];
  const zones = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 16);
  await Promise.all(zones.map(async ([zone, demand]) => {
    // Redis bounds candidate search; filter authoritative 60s presence.
    const ids = await redisClient.geoSearch("riders:locations", zoneCenter(zone),
      { radius: 2, unit: "km" }, { SORT: "ASC", COUNT: 100 });
    const presence = ids.length ? await redisClient.mGet(ids.map(id => `riders:online:${id}`)) : [];
    const online = ids.filter((_, i) => presence[i] !== null);
    let slots = 0;
    if (online.length) {
      const { rows: [row] } = await pool.query<{ slots: number }>(
        `SELECT COALESCE(sum(GREATEST(0, r.capacity -
           (SELECT count(*) FROM orders WHERE assigned_rider_id=r.actor_id AND status IN ('READY','PICKED_UP')) -
           (SELECT count(*) FROM dispatch_offers WHERE rider_id=r.actor_id AND status='PENDING' AND expires_at>clock_timestamp())
         )),0)::int AS slots FROM riders r WHERE r.actor_id=ANY($1::uuid[])`, [online]);
      slots = row.slots;
    }
    const ratio = pressure(demand, slots);
    ratios.set(zone, ratio);
    samples.push({ zone, demand, free_slots: slots, pressure: ratio, search_radius_km: surgeRadius(ratio) });
  }));
  lastSample = { observed_at: new Date().toISOString(), due_sample_count: orders.length,
    zones: samples.sort((a,b) => b.pressure - a.pressure || a.zone.localeCompare(b.zone)) };
  return ratios;
}
