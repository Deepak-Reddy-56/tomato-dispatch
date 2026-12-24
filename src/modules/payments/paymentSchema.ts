import { z } from "zod";

export const paymentSucceededSchema = z
  .object({
    id: z.string().min(1).max(255),
    type: z.literal("payment.succeeded"),
    data: z
      .object({
        order_id: z.string().uuid(),
        amount: z.int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export type PaymentSucceededEvent = z.infer<typeof paymentSucceededSchema>;
