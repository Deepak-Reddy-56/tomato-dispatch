import {z} from "zod";
import { orderStatuses } from "./orderState.js";

export const createOrderSchema = z.object({
  restaurant_id: z.string().uuid(),
  delivery_location: z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
    }),
  items: z
    .array(
      z.object({
        menu_item_id: z.string().uuid(),
        quantity: z.int().positive().max(1000),
      }),
    )
    .min(1)
    .max(100),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const updateOrderStatusSchema = z.object({
  status: z.enum(orderStatuses),
}).strict();

export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;