import { z } from "zod";
import { env } from "../../config/env.js";

export type SupportToolName = "get_order_status" | "get_delay_reason";
export type ToolSelection = { name: SupportToolName; mode: "model" | "local" };

const responseSchema = z.object({
  choices: z.array(z.object({ message: z.object({
    tool_calls: z.array(z.object({ function: z.object({
      name: z.enum(["get_order_status", "get_delay_reason"]),
      arguments: z.string(),
    }) })).min(1),
  }) })).min(1),
});

function localSelection(question: string): ToolSelection {
  return { name: /late|delay|taking.*long|why|slow|wait/i.test(question) ? "get_delay_reason" : "get_order_status", mode: "local" };
}

// The model may choose a read-only tool, never an order ID or a fact.
// It receives no order records, coordinates, tokens or payment data.
export async function selectSupportTool(question: string): Promise<ToolSelection> {
  if (!env.SUPPORT_API_KEY) return localSelection(question);
  try {
    const response = await fetch(`${env.SUPPORT_API_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${env.SUPPORT_API_KEY}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        model: env.SUPPORT_MODEL,
        messages: [
          { role: "system", content: "Choose one read-only tool based on the customer's intent. Use get_delay_reason for questions about lateness and get_order_status for location/status. Never supply factual answers or arguments." },
          { role: "user", content: question },
        ],
        tools: [
          { type: "function", function: { name: "get_order_status", description: "Read authorized order status and live tracking", strict: true, parameters: { type: "object", properties: {}, required: [], additionalProperties: false } } },
          { type: "function", function: { name: "get_delay_reason", description: "Classify the authorized order's current stage and possible delay", strict: true, parameters: { type: "object", properties: {}, required: [], additionalProperties: false } } },
        ],
        tool_choice: "required",
        parallel_tool_calls: false,
      }),
    });
    if (!response.ok) return localSelection(question);
    const parsed = responseSchema.parse(await response.json());
    const call = parsed.choices[0].message.tool_calls[0].function;
    if (Object.keys(z.object({}).strict().parse(JSON.parse(call.arguments))).length) return localSelection(question);
    return { name: call.name, mode: "model" };
  } catch {
    return localSelection(question);
  }
}
