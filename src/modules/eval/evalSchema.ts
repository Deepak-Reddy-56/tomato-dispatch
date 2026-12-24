import { z } from "zod";

export const evalActorsSchema = z.object({
  riders: z.number().int().min(0).max(1000),
  restaurants: z.number().int().min(0).max(1000),
  customers: z.number().int().min(0).max(1000),
  near: z.object({
    lat: z.number().min(-85.05112878).max(85.05112878),
    lng: z.number().min(-180).max(180),
  }).strict().transform(({ lat, lng }) => ({ latitude: lat, longitude: lng })),
  rider_capacity: z.number().int().min(1).max(100),
});

export type EvalActorsInput = z.infer<typeof evalActorsSchema>;
