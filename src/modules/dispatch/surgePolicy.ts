import type { Point } from "./routePlanner.js";

export type DueOrder = { order_id: string; latitude: number | null; longitude: number | null; created_at: Date; next_attempt_at: Date };
const CELL_DEGREES = 0.02;
const FAIRNESS_MS = 30_000;

// A coarse city grid (~2.2 km north-south). Do not use it for billing.
export function zoneFor(point: Point | null): string {
  if (!point) return "unknown";
  return `${Math.floor(point.latitude / CELL_DEGREES)}:${Math.floor(point.longitude / CELL_DEGREES)}`;
}

export function zoneCenter(zone: string): Point {
  const [lat, lng] = zone.split(":").map(Number);
  return { latitude: (lat + 0.5) * CELL_DEGREES, longitude: (lng + 0.5) * CELL_DEGREES };
}

export function orderZone(order: DueOrder): string {
  return zoneFor(order.latitude === null || order.longitude === null ? null :
    { latitude: order.latitude, longitude: order.longitude });
}

export function pressure(demand: number, slots: number): number {
  return demand / Math.max(1, slots);
}

export function surgeRadius(pressureRatio: number): number {
  return pressureRatio >= 4 ? 10 : pressureRatio >= 2 ? 5 : 2;
}

/** Prioritize pressured zones among recent work; any job waiting >30s
 * takes precedence in due-time order. The sample is bounded by the worker. */
export function prioritizeDueOrders(orders: DueOrder[], ratios: ReadonlyMap<string, number>, now = Date.now()) {
  return [...orders].sort((a, b) => {
    const oldA = now - a.created_at.getTime() >= FAIRNESS_MS;
    const oldB = now - b.created_at.getTime() >= FAIRNESS_MS;
    if (oldA !== oldB) return oldA ? -1 : 1;
    if (!oldA) {
      const diff = Math.min(8, ratios.get(orderZone(b)) ?? 0) - Math.min(8, ratios.get(orderZone(a)) ?? 0);
      if (diff !== 0) return diff;
    }
    return a.next_attempt_at.getTime() - b.next_attempt_at.getTime()
      || a.created_at.getTime() - b.created_at.getTime() || a.order_id.localeCompare(b.order_id);
  });
}
