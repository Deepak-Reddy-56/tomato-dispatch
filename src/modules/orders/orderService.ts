import { calculateMenuPrice } from "../restaurants/menuPricing.js";
import { createHash } from "node:crypto";
import { withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import type { UserRole } from "../../plugins/auth.js";
import type { CreateOrderInput } from "./orderSchema.js";
import { allowedState, type OrderStatus } from "./orderState.js";
import { publishOrderTrackingUpdate } from "./orderTrackingService.js";
import {
  findAvailableMenuItems,
  findOrderDetails,
  findOrderForStatusUpdate,
  findOrderByIdempotencyKey,
  enqueueOrderForDispatch,
  insertOrder,
  insertOrderItems,
  type MenuItemRow,
  type OrderDetailRow,
  type OrderForStatusUpdate,
  type OrderItemToInsert,
  type OrderRow,
  updateOrderStatus as persistOrderStatus,
} from "./orderRepository.js";

type PricedOrder = {
  totalCents: number;
  items: OrderItemToInsert[];
};

function hashOrderRequest(input: CreateOrderInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        restaurant_id: input.restaurant_id,
        delivery_location: input.delivery_location,
        items: input.items,
      }),
    )
    .digest("hex");
}

function assertIdempotencyRequestMatches(
  order: OrderRow,
  requestHash: string,
): void {
  if (order.request_hash !== requestHash) {
    throw Errors.conflict(
      "IDEMPOTENCY_KEY_REUSED",
      "This Idempotency-Key was already used with a different order request",
    );
  }
}

export function priceOrder(
  input: CreateOrderInput,
  menuItems: MenuItemRow[],
  now = Date.now(),
): PricedOrder {
  const menuItemsById = new Map(menuItems.map((item) => [item.id, item]));
  const items = input.items.map((requestedItem) => {
    const menuItem = menuItemsById.get(requestedItem.menu_item_id);
    if (!menuItem) {
      throw Errors.badRequest(
        "MENU_ITEM_UNAVAILABLE",
        "One or more menu items are unavailable for this restaurant",
      );
    }

    const price = calculateMenuPrice(menuItem, now);
    return {
      menuItemId: menuItem.id,
      name: menuItem.name,
      quantity: requestedItem.quantity,
      unitPriceCents: price.price_cents,
      baseUnitPriceCents: price.base_price_cents,
    };
  });

  const totalCents = items.reduce(
    (total, item) => total + item.unitPriceCents * item.quantity,
    0,
  );
  if (!Number.isSafeInteger(totalCents) || totalCents > 2_147_483_647) {
    throw Errors.badRequest("ORDER_TOTAL_TOO_LARGE", "Order total is too large");
  }

  return { totalCents, items };
}

export async function createOrder(
  input: CreateOrderInput,
  customerId: string,
  idempotencyKey: string,
): Promise<OrderRow> {
  const requestHash = hashOrderRequest(input);
  return withTransaction(async (client) => {
    const existingOrder = await findOrderByIdempotencyKey(
      client,
      customerId,
      idempotencyKey,
    );
    if (existingOrder) {
      assertIdempotencyRequestMatches(existingOrder, requestHash);
      return existingOrder;
    }

    const menuItemIds = input.items.map((item) => item.menu_item_id);
    const menuItems = await findAvailableMenuItems(
      client,
      input.restaurant_id,
      menuItemIds,
      customerId,
    );
    const pricedOrder = priceOrder(input, menuItems);

    const order = await insertOrder(
      client,
      customerId,
      input.restaurant_id,
      input.delivery_location,
      idempotencyKey,
      requestHash,
      pricedOrder.totalCents,
    );

    if (!order) {
      const concurrentlyCreatedOrder = await findOrderByIdempotencyKey(
        client,
        customerId,
        idempotencyKey,
      );
      if (!concurrentlyCreatedOrder) {
        throw new Error("Idempotent order insert conflicted but no order was found");
      }
      assertIdempotencyRequestMatches(concurrentlyCreatedOrder, requestHash);
      return concurrentlyCreatedOrder;
    }

    await insertOrderItems(client, order.id, pricedOrder.items);
    return order;
  });
}

function assertCanUpdateStatus(
  order: OrderForStatusUpdate,
  nextStatus: OrderStatus,
  actor: { sub: string; role: UserRole },
): void {
  if (!allowedState(order.status, nextStatus)) {
    throw Errors.conflict(
      "INVALID_ORDER_TRANSITION",
      `Cannot change order status from ${order.status} to ${nextStatus}`,
    );
  }

  if (nextStatus === "CANCELLED") {
    const customerMayCancel =
      actor.role === "customer" &&
      actor.sub === order.customer_id &&
      order.status === "PLACED";
    const restaurantMayCancel =
      actor.role === "restaurant" &&
      actor.sub === order.restaurant_id &&
      order.status !== "PICKED_UP";
    const adminMayCancel =
      actor.role === "admin" && order.status !== "PICKED_UP";

    if (!customerMayCancel && !restaurantMayCancel && !adminMayCancel) {
      throw Errors.forbidden("You cannot cancel this order at its current status");
    }
    return;
  }

  const restaurantMayAdvance =
    (nextStatus === "ACCEPTED" || nextStatus === "READY") &&
    actor.role === "restaurant" &&
    actor.sub === order.restaurant_id;
  const riderMayAdvance =
    (nextStatus === "PICKED_UP" || nextStatus === "DELIVERED") &&
    actor.role === "rider" &&
    actor.sub === order.assigned_rider_id;
  const adminMayAdvance = actor.role === "admin";

  if (!restaurantMayAdvance && !riderMayAdvance && !adminMayAdvance) {
    throw Errors.forbidden("You cannot make this order status change");
  }

  if ((nextStatus === "PICKED_UP" || nextStatus === "DELIVERED") && !order.assigned_rider_id) {
    throw Errors.conflict("RIDER_REQUIRED", "An assigned rider is required");
  }

  if (nextStatus === "ACCEPTED" && order.payment_status !== "SUCCEEDED") {
    throw Errors.conflict(
      "PAYMENT_REQUIRED",
      "An order can only be accepted after payment succeeds",
    );
  }
}

export async function changeOrderStatus(
  orderId: string,
  nextStatus: OrderStatus,
  actor: { sub: string; role: UserRole },
): Promise<OrderRow> {
  const updatedOrder = await withTransaction(async (client) => {
    const order = await findOrderForStatusUpdate(client, orderId);
    if (!order) {
      throw Errors.notFound("Order");
    }

    assertCanUpdateStatus(order, nextStatus, actor);
    if (nextStatus === "DELIVERED" && order.delivery_confirmation_required) {
      throw Errors.conflict("CUSTOMER_CONFIRMATION_REQUIRED", "Request delivery confirmation from the customer first");
    }
    const updatedOrder = await persistOrderStatus(client, orderId, nextStatus);
    if (!updatedOrder) {
      throw new Error("Order disappeared while its status was being updated");
    }
    if (nextStatus === "READY") {
      await enqueueOrderForDispatch(client, orderId);
    }
    if (nextStatus === "CANCELLED") {
      await client.query(
        `UPDATE dispatch_offers
         SET status = 'EXPIRED', responded_at = now()
         WHERE order_id = $1 AND status = 'PENDING'`,
        [orderId],
      );
      await client.query(
        `UPDATE dispatch_outbox
         SET dispatch_completed_at = now()
         WHERE order_id = $1 AND dispatch_completed_at IS NULL`,
        [orderId],
      );
    }
    return updatedOrder;
  });
  await publishOrderTrackingUpdate(orderId, "status");
  return updatedOrder;
}

export async function getOrderForActor(
  orderId: string,
  actor: { sub: string; role: UserRole },
): Promise<OrderDetailRow> {
  const order = await findOrderDetails(orderId);
  if (!order) {
    throw Errors.notFound("Order");
  }

  const mayView =
    actor.role === "admin" ||
    (actor.role === "customer" && actor.sub === order.customer_id) ||
    (actor.role === "restaurant" && actor.sub === order.restaurant_id) ||
    (actor.role === "rider" && actor.sub === order.assigned_rider_id);
  if (!mayView) {
    throw Errors.forbidden("You cannot view this order");
  }

  return order;
}
