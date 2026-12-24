import { z } from "zod";

export const evalActorsSchema = z.object({
  riders: z.number().int().min(0).max(1000),
  restaurants: z.number().int().min(0).max(1000),
  customers: z.number().int().min(0).max(1000),
  near: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(100),
});

export type EvalActorsInput = z.infer<typeof evalActorsSchema>;
