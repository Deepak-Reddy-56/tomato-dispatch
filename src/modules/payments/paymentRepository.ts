import type { PoolClient } from "pg";

export type PaymentOrderRow = {
  id: string;
  status: string;
  payment_status: "PENDING" | "SUCCEEDED" | "FAILED";
  total_cents: number;
};

export type PaymentEventRow = {
  order_id: string;
  payload_hash: string;
};

export async function findOrderForPayment(
  client: PoolClient,
  orderId: string,
): Promise<PaymentOrderRow | undefined> {
  const result = await client.query<PaymentOrderRow>(
    `SELECT id, status, payment_status, total_cents
     FROM orders
     WHERE id = $1
     FOR UPDATE`,
    [orderId],
  );
  return result.rows[0];
}

export async function insertPaymentEvent(
  client: PoolClient,
  eventId: string,
  orderId: string,
  amountCents: number,
  payloadHash: string,
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO payment_events (event_id, order_id, amount_cents, payload_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [eventId, orderId, amountCents, payloadHash],
  );
  return result.rowCount === 1;
}

export async function findPaymentEvent(
  client: PoolClient,
  eventId: string,
): Promise<PaymentEventRow | undefined> {
  const result = await client.query<PaymentEventRow>(
    `SELECT order_id, payload_hash
     FROM payment_events
     WHERE event_id = $1`,
    [eventId],
  );
  return result.rows[0];
}

export async function markOrderPaymentSucceeded(
  client: PoolClient,
  orderId: string,
): Promise<void> {
  await client.query(
    `UPDATE orders
     SET payment_status = 'SUCCEEDED'
     WHERE id = $1
       AND payment_status <> 'SUCCEEDED'`,
    [orderId],
  );
}
