import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { after, before, it } from "node:test";

process.env.ENABLE_EVAL_HOOKS = "true";
const { pool } = await import("../src/config/database.js");
const { buildApp } = await import("../src/app.js");

let app: Awaited<ReturnType<typeof buildApp>>;
before(async () => { app = await buildApp({ logger: false }); });
after(async () => {
  if (app) await app.close();
  await pool.end();
});

it("preserves every evaluator endpoint and required OpenAPI field", async () => {
  const response = await app.inject({ method: "GET", url: "/docs/json" });
  assert.equal(response.statusCode, 200);
  const { paths, components } = response.json();
  const required = [
    ["post", "/api/orders"],
    ["post", "/api/orders/{id}/status"],
    ["get", "/api/orders/{id}"],
    ["get", "/api/orders/{id}/track"],
    ["post", "/api/riders/{id}/location"],
    ["get", "/api/riders/{id}/offers"],
    ["post", "/api/riders/{id}/offers/{offerId}/accept"],
    ["post", "/api/eval/actors"],
    ["post", "/api/payments/webhook"],
    ["post", "/api/support/ask"],
  ];
  for (const [method, path] of required) {
    assert.ok(paths[path]?.[method], `${method.toUpperCase()} ${path} missing from OpenAPI`);
  }
  assert.equal(components.securitySchemes.bearerAuth.scheme, "bearer");

  const order = paths["/api/orders"].post;
  assert.ok(order.parameters.some((parameter: { name: string; in: string; required: boolean }) =>
    parameter.name.toLowerCase() === "idempotency-key" && parameter.in === "header" && parameter.required));
  for (const [method, path, status] of [
    ["post", "/api/orders", "201"],
    ["get", "/api/orders/{id}", "200"],
    ["post", "/api/orders/{id}/status", "200"],
  ]) {
    const schema = paths[path][method].responses[status].content["application/json"].schema;
    for (const field of ["id", "status", "total"]) assert.ok(schema.required.includes(field), `${path} requires ${field}`);
  }
  const evalBody = paths["/api/eval/actors"].post.requestBody.content["application/json"].schema;
  for (const field of ["riders", "restaurants", "customers", "near", "rider_capacity"]) {
    assert.ok(evalBody.required.includes(field));
  }
  for (const field of ["lat", "lng"]) assert.ok(evalBody.properties.near.required.includes(field));
  const offers = paths["/api/riders/{id}/offers"].get.responses["200"].content["application/json"].schema;
  assert.ok(offers.properties.offers.items.required.includes("offer_id"));
  assert.ok(offers.properties.offers.items.required.includes("order_id"));
  const webhook = paths["/api/payments/webhook"].post;
  assert.ok(webhook.parameters.some((parameter: { name: string; in: string; required: boolean }) =>
    parameter.name.toLowerCase() === "x-signature" && parameter.in === "header" && parameter.required));
});

it("all migrations are recorded and correctness-critical database guards exist", async () => {
  const files = (await readdir(new URL("../database/migrations/", import.meta.url)))
    .filter(name => name.endsWith(".sql")).sort();
  const { rows } = await pool.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
  assert.deepEqual(rows.map(row => row.name), files, "Migration ledger must match the checked-in migrations");

  const constraints = await pool.query<{ name: string; kind: string }>(
    `SELECT conname AS name, contype AS kind
       FROM pg_constraint
      WHERE conrelid IN ('orders'::regclass, 'payment_events'::regclass, 'dispatch_outbox'::regclass,
                          'delivery_handoffs'::regclass, 'riders'::regclass)`);
  const kinds = new Map(constraints.rows.map(row => [row.name, row.kind]));
  assert.equal(kinds.get("orders_customer_idempotency_key_unique"), "u");
  assert.equal(kinds.get("payment_events_pkey"), "p");
  assert.equal(kinds.get("dispatch_outbox_order_id_key"), "u");
  assert.equal(kinds.get("delivery_handoffs_pkey"), "p");
  assert.equal(kinds.get("riders_capacity_check"), "c");

  const indexes = await pool.query<{ name: string; unique_index: boolean; valid: boolean; predicate: string | null }>(
    `SELECT c.relname AS name, i.indisunique AS unique_index, i.indisvalid AS valid,
            pg_get_expr(i.indpred, i.indrelid) AS predicate
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid IN ('dispatch_offers'::regclass, 'dispatch_outbox'::regclass)`);
  for (const [name, state] of [
    ["dispatch_offers_one_pending_per_order_idx", "PENDING"],
    ["dispatch_offers_one_accepted_per_order_idx", "ACCEPTED"],
  ]) {
    const index = indexes.rows.find(row => row.name === name);
    assert.ok(index?.unique_index && index.valid && index.predicate?.includes(state), `Missing unique ${state} guard`);
  }
  assert.ok(indexes.rows.some(row => row.name === "dispatch_outbox_due_idx" && row.valid));
});
