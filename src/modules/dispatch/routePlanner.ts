/**
 * Small, deterministic pickup/dropoff planner. Enumerate every precedence-
 * respecting route for up to two orders, using geographic distance, not
 * external routing calls inside dispatch transactions.
 */
export type Point = { latitude: number; longitude: number };
export type RouteOrder = { id: string; pickup: Point | null; dropoff: Point };
export type RouteStop = Point & { order_id: string; action: "PICKUP" | "DROPOFF"; cumulative_km: number };
export type RoutePlan = { distance_km: number; stops: RouteStop[] };

export function distanceKm(a: Point, b: Point): number {
  const rad = (v: number) => v * Math.PI / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2
    + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude))
      * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

function routes(origin: Point, orders: RouteOrder[]): RoutePlan[] {
  if (orders.length > 2) throw new Error("Route planner supports at most two orders");
  const candidates: RoutePlan[] = [];
  const visit = (at: Point, picked: Set<string>, delivered: Set<string>, stops: RouteStop[], total: number) => {
    if (delivered.size === orders.length) {
      candidates.push({ distance_km: total, stops });
      return;
    }
    for (const order of orders) {
      if (delivered.has(order.id)) continue;
      const action = picked.has(order.id) ? "DROPOFF" : "PICKUP";
      const point = action === "PICKUP" ? order.pickup! : order.dropoff;
      const km = total + distanceKm(at, point);
      visit(point,
        action === "PICKUP" ? new Set([...picked, order.id]) : picked,
        action === "DROPOFF" ? new Set([...delivered, order.id]) : delivered,
        [...stops, { ...point, order_id: order.id, action, cumulative_km: km }], km);
    }
  };
  visit(origin, new Set(orders.filter(o => o.pickup === null).map(o => o.id)), new Set(), [], 0);
  return candidates.sort((a, b) => a.distance_km - b.distance_km);
}

export function shortestRoute(origin: Point, orders: RouteOrder[]): RoutePlan {
  return routes(origin, orders)[0];
}

/** Reject a batch unless both orders' dropoffs stay within a bounded detour
 * and sharing saves at least 100 m of estimated travel vs separate trips.
 * This is a bounded geographic heuristic, not road/traffic optimization. */
export function compatibleBatch(origin: Point, existing: RouteOrder, incoming: RouteOrder): RoutePlan | null {
  const baseline = new Map([existing, incoming].map(o => [o.id, shortestRoute(origin, [o]).distance_km]));
  const separate = [...baseline.values()].reduce((a, b) => a + b, 0);
  return routes(origin, [existing, incoming]).find(plan =>
    separate - plan.distance_km >= 0.1 &&
    plan.stops.filter(s => s.action === "DROPOFF").every(stop => {
      const direct = baseline.get(stop.order_id)!;
      // Permit up to 25% extra distance with a 250 m allowance, capped at 1 km.
      return stop.cumulative_km - direct <= Math.min(1, 0.25 + direct * 0.25);
    })) ?? null;
}
