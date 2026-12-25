import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import Fastify from "fastify";

process.env.NODE_ENV = "production";
process.env.DEPLOYMENT_PROFILE = "evaluation";
process.env.ENABLE_EVAL_HOOKS = "true";
process.env.JWT_SECRET = "test-fixture-signing-secret-not-for-deployment";
process.env.WEBHOOK_SECRET = "whsec_aiopen_r2_test";
process.env.DATABASE_URL = "postgresql://tomato:fixture@127.0.0.1:5432/tomato";

const { registerAuth } = await import("../src/plugins/auth.js");
const { registerErrorHandler } = await import("../src/plugins/errorHandler.js");

test("production JWTs require expiry, valid claims and HS256", async () => {
  const app = Fastify();
  registerErrorHandler(app);
  await registerAuth(app);
  app.get("/protected", { preHandler: app.requireRole("customer") }, async () => ({ ok: true }));
  try {
    const sub = randomUUID();
    const active = app.jwt.sign({ sub, role: "customer" }, { expiresIn: "1h" });
    const noExpiry = app.jwt.sign({ sub, role: "customer" });
    const expired = app.jwt.sign({ sub, role: "customer", exp: Math.floor(Date.now() / 1000) - 60 });
    const wrongRole = app.jwt.sign({ sub, role: "rider" }, { expiresIn: "1h" });

    const header = Buffer.from(JSON.stringify({ alg: "HS384", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
      sub, role: "customer", exp: Math.floor(Date.now() / 1000) + 3600,
    })).toString("base64url");
    const signature = createHmac("sha384", process.env.JWT_SECRET!)
      .update(`${header}.${payload}`).digest("base64url");

    const request = (token: string) => app.inject({
      url: "/protected", headers: { authorization: `Bearer ${token}` },
    });
    assert.equal((await request(active)).statusCode, 200);
    for (const token of [noExpiry, expired, `${header}.${payload}.${signature}`]) {
      assert.equal((await request(token)).statusCode, 401);
    }
    assert.equal((await request(wrongRole)).statusCode, 403);
  } finally {
    await app.close();
  }
});
