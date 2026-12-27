import assert from "node:assert/strict";
import { after, before, it } from "node:test";

process.env.ENABLE_EVAL_HOOKS = "false";

const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");

let app: Awaited<ReturnType<typeof buildApp>>;

before(async () => {
  app = await buildApp();
});

after(async () => {
  if (app) {
    await app.close();
  }
  await pool.end();
});

it("does not register the evaluation actor hook when disabled", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {},
  });

  assert.equal(response.statusCode, 404);
});

it("keeps the application as the root entry point", async () => {
  const root = await app.inject({ method: "GET", url: "/" });
  assert.equal(root.statusCode, 302);
  assert.equal(root.headers.location, "/app/");
});

it("does not expose demo assets or dispatch pressure when evaluation is disabled", async () => {
  for (const url of ["/live-demo", "/live-demo/", "/demo/style.css", "/demo/app.js", "/demo/client.js", "/demo/route-map.js", "/demo/icon.png", "/demo/preview.png", "/api/eval/dispatch-policy"]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 404);
  }
});

it("does not expose the application mock payment route without evaluation hooks", async () => {
  const response=await app.inject({method:"POST",url:"/api/portal/orders/00000000-0000-4000-8000-000000000001/mock-payment"});
  assert.equal(response.statusCode,404);
});
