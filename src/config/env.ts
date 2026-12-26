import "dotenv/config";
import { z } from "zod";

const developmentJwtSecret =
  "local-development-secret-do-not-use-in-production";
const evaluationWebhookSecret = "whsec_aiopen_r2_test";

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
  SUPPORT_MODEL_RPM: z.coerce.number().int().min(1).max(60).default(8),
  SUPPORT_MODEL_RPD: z.coerce.number().int().min(1).max(3000).default(80),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(1).default(0),
  APP_PUBLIC_ORIGIN: z.string().url().refine(value => URL.canParse(value) && new URL(value).origin === value).optional(),
  ENABLE_CUSTOMER_SIGNUP: z.string().transform(v => v === "true" || v === "1").default(false),
  ENABLE_ROUTE_BATCHING: z.string().transform(v => v === "true" || v === "1").default(false),
  ENABLE_SURGE_DISPATCH: z.string().transform(v => v === "true" || v === "1").default(false),
  DISPATCH_POLL_MS: z.coerce.number().int().min(100).max(5000).default(250),
  ROUTING_PROFILE: z.string().regex(/^[a-z0-9_-]+$/).default("driving"),
});

const parsedEnv = envSchema.parse(process.env);

const isProduction = parsedEnv.NODE_ENV === "production";
const isEvaluation = parsedEnv.DEPLOYMENT_PROFILE === "evaluation";

if (isProduction || isEvaluation) {
  if (!parsedEnv.JWT_SECRET || parsedEnv.JWT_SECRET === developmentJwtSecret) {
    throw new Error("A private JWT_SECRET is required for production and evaluation deployments");
  }
}

if (isProduction) {
  if (parsedEnv.APP_PUBLIC_ORIGIN && !parsedEnv.APP_PUBLIC_ORIGIN.startsWith("https://")) {
    throw new Error("APP_PUBLIC_ORIGIN must use HTTPS in production");
  }
  if (!parsedEnv.WEBHOOK_SECRET) {
    throw new Error("WEBHOOK_SECRET must be configured in production");
  }
  if (parsedEnv.ENABLE_EVAL_HOOKS && !isEvaluation) {
    throw new Error("Evaluation hooks require an isolated evaluation deployment");
  }
  if (!isEvaluation && (parsedEnv.WEBHOOK_SECRET === evaluationWebhookSecret
    || parsedEnv.WEBHOOK_SECRET.length < 32)) {
    throw new Error("Standard production requires a private WEBHOOK_SECRET of at least 32 characters");
  }
  if (parsedEnv.JWT_SECRET === parsedEnv.WEBHOOK_SECRET) {
    throw new Error("JWT_SECRET and WEBHOOK_SECRET must be independent");
  }
}

export const env = {
  ...parsedEnv,
  JWT_SECRET: parsedEnv.JWT_SECRET ?? developmentJwtSecret,
  WEBHOOK_SECRET: parsedEnv.WEBHOOK_SECRET ?? evaluationWebhookSecret,
};
