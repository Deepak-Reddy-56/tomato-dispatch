import type { TrackingSnapshot } from "../orders/orderTrackingService.js";
import type { OrderDetailRow } from "../orders/orderRepository.js";

export type DelayCode =
  | "PAYMENT_PENDING" | "AWAITING_RESTAURANT" | "RESTAURANT_PREPARING"
  | "WAITING_FOR_RIDER" | "RIDER_LOCATION_STALE" | "AWAITING_PICKUP"
  | "IN_TRANSIT" | "AWAITING_CUSTOMER_CONFIRMATION" | "COMPLETED" | "CANCELLED";

export interface DelayAssessment {
  code: DelayCode;
  detail: string;
  is_delayed: boolean;
  stage_age_seconds: number;
  threshold_seconds: number | null;
}

// Operational stage-age thresholds, not customer promises or proof of a cause.
export function classifyDelay(
  order: Pick<OrderDetailRow, "status" | "payment_status" | "status_changed_at">,
  tracking: Pick<TrackingSnapshot, "eta_status" | "assigned_rider_id" | "rider_location" | "delivery_request">,
  now = Date.now(),
): DelayAssessment {
  const age = Math.max(0, Math.floor((now - order.status_changed_at.getTime()) / 1000));
  const assess = (code: DelayCode, detail: string, threshold: number | null): DelayAssessment => ({
    code, detail, stage_age_seconds: age, threshold_seconds: threshold,
    is_delayed: threshold !== null && age >= threshold,
  });
  switch (order.status) {
    case "PLACED":
      return order.payment_status !== "SUCCEEDED"
        ? assess("PAYMENT_PENDING", "Payment has not been confirmed.", 300)
        : assess("AWAITING_RESTAURANT", "The restaurant has not accepted the order yet.", 180);
    case "ACCEPTED":
      return assess("RESTAURANT_PREPARING", "The restaurant has accepted the order but has not marked it ready.", 1200);
    case "READY":
      if (!tracking.assigned_rider_id) return assess("WAITING_FOR_RIDER", "The order is ready and is waiting for a rider assignment.", 180);
      if (!tracking.rider_location) return assess("RIDER_LOCATION_STALE", "A rider is assigned, but their latest location is unavailable or stale.", 60);
      return assess("AWAITING_PICKUP", "A rider is assigned, but pickup has not been confirmed.", 600);
    case "PICKED_UP":
      if (tracking.delivery_request) return assess("AWAITING_CUSTOMER_CONFIRMATION", "Your rider has requested delivery confirmation. Only confirm receipt once you have received your food.", null);
      if (!tracking.rider_location) return assess("RIDER_LOCATION_STALE", "Pickup is confirmed, but the rider's latest location is unavailable or stale.", 60);
      return assess("IN_TRANSIT", "The order has been picked up and delivery is not yet confirmed.", 1800);
    case "DELIVERED": return assess("COMPLETED", "Delivery is confirmed.", null);
    case "CANCELLED": return assess("CANCELLED", "The order was cancelled.", null);
  }
}
