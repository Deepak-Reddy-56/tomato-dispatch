import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  JWT_SECRET: z.string().min(16).default("dev-jwt-secret-change-in-prod"),
  WEBHOOK_SECRET: z.string().min(1).default("whsec_aiopen_r2_test"),
  ENABLE_EVAL_HOOKS: z
    .string()
    .transform((v) => v === "true" || v === "1")
    .default(false),
});

export const env = envSchema.parse(process.env);