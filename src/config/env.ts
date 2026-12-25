import "dotenv/config";
import { z } from "zod";

const developmentJwtSecret =
  "local-development-secret-do-not-use-in-production";

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DEPLOYMENT_PROFILE: z.enum(["standard", "evaluation"]).default("standard"),
  JWT_SECRET: z.string().min(32).optional(),
  WEBHOOK_SECRET: z.string().min(1).optional(),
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
  SUPPORT_API_KEY: z.preprocess(v => v === "" ? undefined : v, z.string().min(1).optional()),
  SUPPORT_API_BASE_URL: z.string().url().refine(v => v.startsWith("https://")).default("https://api.openai.com/v1"),
  SUPPORT_MODEL: z.string().min(1).default("gpt-5-mini"),
  ENABLE_ROUTE_BATCHING: z.string().transform(v => v === "true" || v === "1").default(false),
  ENABLE_SURGE_DISPATCH: z.string().transform(v => v === "true" || v === "1").default(false),
  DISPATCH_POLL_MS: z.coerce.number().int().min(100).max(5000).default(250),
  ROUTING_PROFILE: z.string().regex(/^[a-z0-9_-]+$/).default("driving"),
});

const parsedEnv = envSchema.parse(process.env);

if (parsedEnv.NODE_ENV === "production" && !parsedEnv.JWT_SECRET) {
  throw new Error("JWT_SECRET must be configured in production");
}

if (parsedEnv.NODE_ENV === "production" && !parsedEnv.WEBHOOK_SECRET) {
  throw new Error("WEBHOOK_SECRET must be configured in production");
}

if (parsedEnv.NODE_ENV === "production" && parsedEnv.ENABLE_EVAL_HOOKS
  && parsedEnv.DEPLOYMENT_PROFILE !== "evaluation") {
  throw new Error("Evaluation hooks require an isolated evaluation deployment");
}

if (parsedEnv.DEPLOYMENT_PROFILE === "evaluation" && !parsedEnv.JWT_SECRET) {
  throw new Error("Evaluation deployments require a private JWT_SECRET");
}

export const env = {
  ...parsedEnv,
  JWT_SECRET: parsedEnv.JWT_SECRET ?? developmentJwtSecret,
  WEBHOOK_SECRET: parsedEnv.WEBHOOK_SECRET ?? "whsec_aiopen_r2_test",
};