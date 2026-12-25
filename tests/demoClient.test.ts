import assert from "node:assert/strict";
import { test } from "node:test";
import { SseDecoder, percentile95, isTerminal, signMockPayment } from "../public/client.js";
import { createHmac } from "node:crypto";

test("SSE parser handles CRLF, split chunks, multiple messages and comments", () => {
  const parser = new SseDecoder();
  assert.deepEqual(parser.push("event: tracking\r\ndata: {\"status\":\"RE"), []);
  assert.deepEqual(parser.push("ADY\"}\r\n\r"), []);
  assert.deepEqual(parser.push("\n: heartbeat\ndata: first\ndata: second\n\n"), [
    '{"status":"READY"}', "first\nsecond",
  ]);
  assert.deepEqual(parser.push("data:{\"status\":\"DELIVERED\"}\n\n"), ['{"status":"DELIVERED"}']);
});

test("SSE parser bounds unterminated and multi-line events", () => {
  assert.throws(() => new SseDecoder().push("x".repeat(262145)), /too large/);
  const parser = new SseDecoder();
  parser.push("data: " + "x".repeat(200000) + "\n");
  assert.throws(() => parser.push("data: " + "y".repeat(100000) + "\n"), /too large/);
});

test("session percentile uses nearest-rank without mutating samples", () => {
  const data = [20, 1, 5, 100, 3];
  assert.equal(percentile95(data), 100);
  assert.deepEqual(data, [20, 1, 5, 100, 3]);
  assert.equal(percentile95([]), null);
  assert.equal(isTerminal("DELIVERED"), true);
  assert.equal(isTerminal("CANCELLED"), true);
  assert.equal(isTerminal("READY"), false);
});

test("browser mock-payment signature matches the required raw-body contract", async () => {
  const { body, headers } = await signMockPayment({ id: "fixture-order", total: 500 });
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers["X-Signature"]);
  assert.ok(match);
  assert.equal(match[2], createHmac("sha256", "whsec_aiopen_r2_test").update(`${match[1]}.${body}`).digest("hex"));
  assert.equal(JSON.parse(body).data.amount, 500);
});
