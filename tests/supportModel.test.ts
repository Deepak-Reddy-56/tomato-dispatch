import assert from "node:assert/strict";
import { it, mock } from "node:test";

process.env.SUPPORT_API_KEY = "test-only-not-a-real-key";
process.env.SUPPORT_API_BASE_URL = "https://example.invalid/openai/v1/";
const { selectSupportTool } = await import("../src/modules/support/supportModel.js");

it("selects an allowlisted function call from the model without sending order data", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://example.invalid/openai/v1/chat/completions");
    assert.equal(options?.redirect, "error");
    const body = JSON.parse(String(options?.body));
    assert.equal(body.tool_choice, "required");
    assert.deepEqual(body.tools.map((tool: { function: { name: string } }) => tool.function.name),
      ["get_order_status", "get_delay_reason"]);
    assert.ok(body.tools.every((tool: { function: { parameters: { additionalProperties: boolean } } }) =>
      !tool.function.parameters.additionalProperties));
    return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{
      function: { name: "get_delay_reason", arguments: "{}" },
    }] } }] }), { status: 200 });
  });
  try {
    assert.deepEqual(await selectSupportTool("Why is it late?", async () => true), { name: "get_delay_reason", mode: "model" });
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});

it("falls back to the local tool when the provider returns invented arguments", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    choices: [{ message: { tool_calls: [{ function: { name: "get_order_status", arguments: '{"order_id":"other"}' } }] } }],
  }), { status: 200 }));
  try {
    assert.deepEqual(await selectSupportTool("Why is it late?", async () => true), { name: "get_delay_reason", mode: "local" });
  } finally {
    fetchMock.mock.restore();
  }
});
