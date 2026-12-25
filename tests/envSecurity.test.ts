import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// Isolate config imports to test actual startup without services or .env files.
const developmentSecret = "local-development-secret-do-not-use-in-production";
const evaluationSecret = "whsec_aiopen_r2_test";
const privateJwt = "test-fixture-jwt-secret-not-for-deployment";
const privateWebhook = "test-fixture-webhook-secret-not-for-deployment";

function loadConfig(overrides: Record<string, string | undefined>) {
  const processEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DOTENV_CONFIG_PATH: "/nonexistent-tomato-env-security-test",
    NODE_ENV: "production",
    DEPLOYMENT_PROFILE: "standard",
    ENABLE_EVAL_HOOKS: "false",
    DATABASE_URL: "postgresql://tomato:fixture@127.0.0.1:5432/tomato",
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_SECRET: privateJwt,
    WEBHOOK_SECRET: privateWebhook,
    ...overrides,
  };
  for (const key of Object.keys(processEnv)) {
    if (processEnv[key] === undefined) delete processEnv[key];
  }
  const result = spawnSync(process.execPath, [
    "--import", "tsx", "--input-type=module", "-e",
    'await import("./src/config/env.ts")',
  ], { env: processEnv, encoding: "utf8", timeout: 10_000 });
  assert.ifError(result.error);
  return result;
}

test("standard production rejects missing, public or short secrets", () => {
  for (const overrides of [
    { JWT_SECRET: undefined },
    { JWT_SECRET: developmentSecret },
    { WEBHOOK_SECRET: undefined },
    { WEBHOOK_SECRET: evaluationSecret },
    { WEBHOOK_SECRET: "short-secret" },
    { WEBHOOK_SECRET: privateJwt },
  ]) {
    const result = loadConfig(overrides);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /JWT_SECRET|WEBHOOK_SECRET/);
  }
});

test("standard production starts with independent private secrets", () => {
  const result = loadConfig({});
  assert.equal(result.status, 0, result.stderr);
});

test("standard production rejects the evaluation actor hook", () => {
  const result = loadConfig({ ENABLE_EVAL_HOOKS: "true" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Evaluation hooks require an isolated evaluation deployment/);
});

test("isolated production evaluation preserves the mandated webhook secret", () => {
  const config = {
    DEPLOYMENT_PROFILE: "evaluation",
    ENABLE_EVAL_HOOKS: "true",
    WEBHOOK_SECRET: evaluationSecret,
  };
  const valid = loadConfig(config);
  assert.equal(valid.status, 0, valid.stderr);
  const invalid = loadConfig({ ...config, JWT_SECRET: developmentSecret });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /JWT_SECRET/);
});

test("local development retains disposable defaults", () => {
  const result = loadConfig({
    NODE_ENV: "development",
    JWT_SECRET: undefined,
    WEBHOOK_SECRET: undefined,
  });
  assert.equal(result.status, 0, result.stderr);
});
