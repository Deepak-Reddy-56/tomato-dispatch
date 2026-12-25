import assert from "node:assert/strict";
import { it } from "node:test";
import { parseRemoteConfig } from "../scripts/benchmark/remote-config.mjs";

it("keeps the original evaluator workload defaults", () => {
  const config= parseRemoteConfig({});
  assert.equal(config.count, 300);
  assert.equal(config.riderCount, 100);
  assert.equal(config.rate, 3);
  assert.equal(config.deadlineSeconds, 120);
});

it("supports a paced 15-minute cloud workload with separate fixture coordinates", () => {
  const config = parseRemoteConfig({
    EVAL_BASE_URL: "https://evaluation.example",
    CONFIRM_EVAL_SMOKE: "true",
    REMOTE_ORDERS: "2700", REMOTE_RATE: "3", REMOTE_DEADLINE_SECONDS: "1020",
    REMOTE_LAT: "12.60", REMOTE_LNG: "77.60",
  });
  assert.equal(config.count, 2700);
  assert.equal(config.deadlineSeconds, 1020);
  assert.deepEqual(config.near, {lat: 12.6, lng: 77.6});
});

it("rejects unsafe or impossible configurations before creating fixtures", () => {
  for (const env of [
    { EVAL_BASE_URL: "http://evaluation.example" },
    { EVAL_BASE_URL: "https://evaluation.example" },
    { REMOTE_ORDERS: "2700" },
    { REMOTE_DEADLINE_SECONDS: "3600" },
    { REMOTE_RUN_ID: "%'unsafe" },
    { REMOTE_LAT: "90" },
  ]) assert.throws(() => parseRemoteConfig(env));
});
