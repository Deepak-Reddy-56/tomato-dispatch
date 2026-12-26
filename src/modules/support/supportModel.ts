import { routeIntent } from "../assistant/modelRuntime.js";
import type { IntentTool, Selection } from "../assistant/intentModel.js";

export type SupportToolName = "get_order_status" | "get_delay_reason";
export type ToolSelection = Selection<SupportToolName>;

const tools: readonly IntentTool<SupportToolName>[] = [
  { name: "get_order_status", description: "Read authorized order status and live tracking" },
  { name: "get_delay_reason", description: "Classify the authorized order's current stage and possible delay" },
];

export async function selectSupportTool(question: string, reserve?: () => Promise<boolean>): Promise<ToolSelection> {
  const fallback = /late|delay|taking.*long|why|slow|wait/i.test(question) ? "get_delay_reason" : "get_order_status";
  return routeIntent(question, tools, fallback, reserve);
}
