import { pool } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import type { PoolClient } from "pg";
import { compatibleBatch, shortestRoute, type Point, type RouteOrder } from "./routePlanner.js";

type RouteRow = {
  id: string;
  status: string;
  pickup_latitude: number | null;
  pickup_longitude: number | null;
  delivery_latitude: number | null;
  delivery_longitude: number | null;
};

export function routeOrder(row: RouteRow): RouteOrder | null {
  const point = (latitude: number | null, longitude: number | null): Point | null =>
    latitude === null || longitude === null ? null : { latitude, longitude };
  const dropoff = point(row.delivery_latitude, row.delivery_longitude);
  const pickup = row.status === "PICKED_UP" ? null : point(row.pickup_latitude, row.pickup_longitude);
  if (!dropoff || (row.status !== "PICKED_UP" && !pickup)) return null;
  return { id: row.id, pickup, dropoff };
}

/** Read active orders and (optionally) unexpired reservations. A reservation
 * counts as a prospective pickup. Caller may already hold the rider lock;
 * this query deliberately does not lock other orders (order -> rider order). */
export async function riderRouteOrders(riderId: string, includePending = false, client: PoolClient | typeof pool = pool) {
  const result = await client.query<RouteRow>(
    `SELECT o.id, o.status, l.latitude AS pickup_latitude, l.longitude AS pickup_longitude,
       o.delivery_latitude, o.delivery_longitude
     FROM orders o LEFT JOIN restaurant_locations l ON l.restaurant_id=o.restaurant_id
     WHERE (o.assigned_rider_id=$1 AND o.status IN ('READY','PICKED_UP'))
       OR ($2 AND o.status='READY' AND o.assigned_rider_id IS NULL AND EXISTS (
         SELECT 1 FROM dispatch_offers f WHERE f.order_id=o.id AND f.rider_id=$1
           AND f.status='PENDING' AND f.expires_at>clock_timestamp()))
     ORDER BY o.created_at,o.id LIMIT 3`, [riderId, includePending]);
  return result.rows.map(routeOrder);
}

export async function riderPosition(riderId: string): Promise<Point | null> {
  if (!(await redisClient.exists(`riders:online:${riderId}`))) return null;
  const [position] = await redisClient.geoPos("riders:locations", riderId);
  return position ? { latitude: Number(position.latitude), longitude: Number(position.longitude) } : null;
}

export function planAcceptedRoute(position: Point, orders: RouteOrder[]) {
  if (orders.length === 2) return compatibleBatch(position, orders[0], orders[1]) ?? shortestRoute(position, orders);
  return shortestRoute(position, orders);
}

export async function getRiderRoute(riderId: string) {
  const [position, orders] = await Promise.all([riderPosition(riderId), riderRouteOrders(riderId)]);
  if (!position) return { rider_id: riderId, location: null, method: "offline", order_count: orders.length, route: null };
  if (orders.length > 2 || orders.some(order => order === null)) {
    return { rider_id: riderId, location: position, method: "unavailable", order_count: orders.length, route: null };
  }
  const route = planAcceptedRoute(position, orders as RouteOrder[]);
  return { rider_id: riderId, location: position, method: "geographic_estimate", order_count: orders.length, route };
}
