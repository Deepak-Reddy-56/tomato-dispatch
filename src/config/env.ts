import "dotenv/config";
import { z } from "zod";

const developmentJwtSecret =
  "local-development-secret-do-not-use-in-production";

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  JWT_SECRET: z.string().min(32).optional(),
  WEBHOOK_SECRET: z.string().min(1).default("whsec_aiopen_r2_test"),
  ENABLE_EVAL_HOOKS: z
    .string()
    .transform((v) => v === "true" || v === "1")
    .default(false),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default("redis://127.0.0.1:6379"),
  ROUTING_BASE_URL: z
    .string()
    .url()
    .refine((value) => value.startsWith("http://") || value.startsWith("https://"))
    .optional(),
  ROUTING_PROFILE: z.string().regex(/^[a-z0-9_-]+$/).default("driving"),
});

const parsedEnv = envSchema.parse(process.env);

if (parsedEnv.NODE_ENV === "production" && !parsedEnv.JWT_SECRET) {
  throw new Error("JWT_SECRET must be configured in production");
}

if (parsedEnv.NODE_ENV === "production" && parsedEnv.ENABLE_EVAL_HOOKS) {
  throw new Error("ENABLE_EVAL_HOOKS must be disabled in production");
}

export const env = {
  ...parsedEnv,
  JWT_SECRET: parsedEnv.JWT_SECRET ?? developmentJwtSecret,
};