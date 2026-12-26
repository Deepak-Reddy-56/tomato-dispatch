import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import {
  DELIVERY_FIX_MAX_AGE_MS, DELIVERY_FIX_MAX_ACCURACY_M, getDeliveryFix,
} from "../riders/deliveryFix.js";
import { assertDeliveryProximity } from "./deliveryPolicy.js";
import { findOrderForStatusUpdate, updateOrderStatus, type OrderForStatusUpdate } from "./orderRepository.js";
import { publishOrderTrackingUpdate } from "./orderTrackingService.js";

const REQUEST_TTL_SECONDS = 180;

type HandoffRow = {
  request_id: string;
  rider_id: string;
  expires_at: Date;
  confirmed_at: Date | null;
  active: boolean;
};
async function readHandoff(client: PoolClient, orderId: string): Promise<HandoffRow | undefined> {
  const { rows } = await client.query<HandoffRow>(
    `SELECT request_id,rider_id,expires_at,confirmed_at,
       expires_at > clock_timestamp() AS active
     FROM delivery_handoffs WHERE order_id=$1`, [orderId],
  );
  return rows[0];
}
function assertApplicationOrder(order: OrderForStatusUpdate) {
  if (!order.delivery_confirmation_required)
    throw Errors.conflict("HANDOFF_NOT_REQUIRED", "This order uses the standard delivery workflow.");
  if (order.status !== "PICKED_UP" || !order.assigned_rider_id || order.payment_status !== "SUCCEEDED")
    throw Errors.conflict("HANDOFF_NOT_AVAILABLE", "Only paid, picked-up orders with an assigned rider can be handed over.");
}
async function verifyProximity(order: OrderForStatusUpdate) {
  if (!order.assigned_rider_id || order.delivery_latitude === null || order.delivery_longitude === null)
    throw Errors.conflict("HANDOFF_LOCATION_MISSING", "Delivery location is not available.");
  const fix = await getDeliveryFix(order.assigned_rider_id);
  assertDeliveryProximity(fix, { latitude: order.delivery_latitude, longitude: order.delivery_longitude },
    Date.now(), DELIVERY_FIX_MAX_AGE_MS, DELIVERY_FIX_MAX_ACCURACY_M);
}

export async function requestDeliveryHandoff(orderId: string, riderId: string) {
  const request = await withTransaction(async client => {
    // Every status transition and handoff takes the same order row lock.
    const order = await findOrderForStatusUpdate(client, orderId);
    if (!order) throw Errors.notFound("Order");
    if (order.assigned_rider_id !== riderId) throw Errors.forbidden("Only the assigned rider can request delivery confirmation.");
    assertApplicationOrder(order);
    await verifyProximity(order);
    const existing = await readHandoff(client, orderId);
    if (existing?.active && !existing.confirmed_at && existing.rider_id === riderId)
      return { request_id: existing.request_id, expires_at: existing.expires_at };

    const { rows: [created] } = await client.query<{request_id: string; expires_at: Date}>(
      `INSERT INTO delivery_handoffs (order_id,request_id,rider_id,requested_at,expires_at)
       VALUES ($1,$2,$3,statement_timestamp(),statement_timestamp()+$4*interval '1 second')
       ON CONFLICT (order_id) DO UPDATE SET request_id=EXCLUDED.request_id,
         rider_id=EXCLUDED.rider_id, requested_at=EXCLUDED.requested_at,
         expires_at=EXCLUDED.expires_at, confirmed_at=NULL
       RETURNING request_id,expires_at`, [orderId,randomUUID(),riderId,REQUEST_TTL_SECONDS],
    );
    return created;
  });
  await publishOrderTrackingUpdate(orderId, "status");
  return request;
}

export async function confirmDeliveryHandoff(orderId: string, customerId: string, requestId: string) {
  const result = await withTransaction(async client => {
    const order = await findOrderForStatusUpdate(client, orderId);
    if (!order) throw Errors.notFound("Order");
    if (order.customer_id !== customerId) throw Errors.forbidden("Only the customer who placed this order can confirm receipt.");
    const handoff = await readHandoff(client, orderId);
    if (order.status === "DELIVERED" && handoff?.request_id === requestId && handoff.confirmed_at)
      return { id: order.id, status: "DELIVERED" as const };
    assertApplicationOrder(order);
    if (!handoff || handoff.request_id !== requestId || handoff.rider_id !== order.assigned_rider_id
      || !handoff.active || handoff.confirmed_at)
      throw Errors.conflict("HANDOFF_EXPIRED", "This delivery request is no longer active. Ask the rider to request again.");

    // Revalidate proximity at the moment of customer confirmation, not only
    // at request creation. Failure never releases rider capacity.
    await verifyProximity(order);
    const updated = await client.query(
      `WITH stamp AS (SELECT clock_timestamp() AS now)
       UPDATE delivery_handoffs SET confirmed_at=stamp.now FROM stamp
       WHERE order_id=$1 AND request_id=$2 AND confirmed_at IS NULL
         AND expires_at>stamp.now`, [orderId,requestId],
    );
    if (updated.rowCount !== 1) throw Errors.conflict("HANDOFF_EXPIRED", "Delivery request expired. Ask the rider to request again.");
    const delivered = await updateOrderStatus(client, orderId, "DELIVERED");
    if (!delivered) throw new Error("Order disappeared during delivery confirmation");
    return { id: delivered.id, status: delivered.status };
  });
  await publishOrderTrackingUpdate(orderId, "status");
  return result;
}
