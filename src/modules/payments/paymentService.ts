import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import {
  findOrderForPayment,
  findPaymentEvent,
  insertPaymentEvent,
  markOrderPaymentSucceeded,
} from "./paymentRepository.js";
import type { PaymentSucceededEvent } from "./paymentSchema.js";

const signatureToleranceSeconds = 5 * 60;

export function verifyPaymentSignature(
  signatureHeader: string | undefined,
  rawBody: Buffer,
  nowMilliseconds = Date.now(),
): void {
  const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(signatureHeader ?? "");
  if (!match) {
    throw Errors.unauthorized("Invalid payment webhook signature");
  }

  const timestampText = match[1];
  const timestamp = Number(timestampText);
  const currentTimeSeconds = nowMilliseconds / 1000;
  if (
    !Number.isSafeInteger(timestamp) ||
    Math.abs(currentTimeSeconds - timestamp) > signatureToleranceSeconds
  ) {
    throw Errors.unauthorized("Payment webhook signature has expired");
  }

  const expectedSignature = createHmac("sha256", env.WEBHOOK_SECRET)
    .update(`${timestampText}.`)
    .update(rawBody)
    .digest();
  const providedSignature = Buffer.from(match[2], "hex");
  if (!timingSafeEqual(expectedSignature, providedSignature)) {
    throw Errors.unauthorized("Invalid payment webhook signature");
  }
}

export async function processPaymentSucceeded(
  event: PaymentSucceededEvent,
  rawBody: Buffer,
): Promise<{ duplicate: boolean }> {
  const payloadHash = createHash("sha256").update(rawBody).digest("hex");

  return withTransaction(async (client) => {
    const order = await findOrderForPayment(client, event.data.order_id);
    if (!order) {
      throw Errors.notFound("Order");
    }

    if (event.data.amount !== order.total_cents) {
      throw Errors.conflict(
        "PAYMENT_AMOUNT_MISMATCH",
        "Payment amount does not match the order total",
      );
    }

    const inserted = await insertPaymentEvent(
      client,
      event.id,
      order.id,
      event.data.amount,
      payloadHash,
    );

    if (!inserted) {
      const existingEvent = await findPaymentEvent(client, event.id);
      if (!existingEvent) {
        throw new Error("Payment event conflict occurred but no event was found");
      }
      if (
        existingEvent.order_id !== order.id ||
        existingEvent.payload_hash !== payloadHash
      ) {
        throw Errors.conflict(
          "PAYMENT_EVENT_ID_REUSED",
          "Payment event ID was already used with different event data",
        );
      }

      return { duplicate: true };
    }

    await markOrderPaymentSucceeded(client, order.id);
    return { duplicate: false };
  });
}
