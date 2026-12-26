import { z } from "zod";

export type IntentTool<T extends string> = { name: T; description: string };
export type Selection<T extends string> = { name: T; mode: "model" | "local" };
export type IntentModelConfig = { key: string; baseUrl: string; model: string; reserve: () => Promise<boolean> };

const oneCall = z.object({
  choices: z.array(z.object({
    message: z.object({
      tool_calls: z.array(z.object({
        function: z.object({ name: z.string(), arguments: z.string() }),
      })).length(1),
    }),
  })).length(1),
});

// Only these task-related words, not the original free-form question, can
// leave our server. Numbers, identifiers, dish names, emails, secrets,
// database values, and arbitrary instructions are never added to the prompt.
const vocabulary = new Set((
  "what which where when why how my own our the a an is are it i we me us you can could should would want need please show tell find get help suggest recommend best top popular " +
  "meal meals dish dishes food menu item items eat hungry choices choice dinner lunch breakfast snack snacks restaurant kitchen " +
  "deal deals discount discounts offer offers promotion promotions special specials savings save price prices cheap cheapest affordable budget under below within " +
  "sold selling sell sales revenue income gross amount quantity units counts count total average performance analytics trend trends graph graphs chart charts daily days day week month " +
  "peak busy busiest quiet slow low least highest lowest hours hour time comparing compare " +
  "order orders status delivery rider pickup ready accepted delivered payment paid late delay delayed waiting arriving arrival eta track tracking location current today yesterday last not no without"
).split(/\s+/));

export function privacyReducedIntent(question: string): string {
  return (question.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter(word => vocabulary.has(word)).slice(0, 80).join(" ");
}

// Never parse provider prose or execute provider-supplied arguments. The
// caller owns the tool registry and all actual query parameters.
export async function selectIntent<T extends string>(
  config: IntentModelConfig | undefined,
  question: string,
  tools: readonly IntentTool<T>[],
  fallback: T,
): Promise<Selection<T>> {
  const local: Selection<T> = { name: fallback, mode: "local" };
  const safe = privacyReducedIntent(question);
  if (!config || !safe || tools.length === 0) return local;
  try {
    if (!await config.reserve()) return local;
    const response = await fetch(config.baseUrl.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + config.key, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(4500),
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: "Choose exactly one of the supplied read-only tools based on the task words. No prose, no arguments. The application owns all data and permissions. If uncertain choose the closest relevant tool." },
          { role: "user", content: safe },
        ],
        tools: tools.map(tool => ({
          type: "function", function: { ...tool, parameters: { type: "object", properties: {}, required: [], additionalProperties: false } },
        })),
        tool_choice: "required",
        parallel_tool_calls: false,
        max_completion_tokens: 768,
        ...(config.model.startsWith("openai/gpt-oss-") ? { reasoning_effort: "low" } : {}),
      }),
    });
    if (!response.ok || !response.body) { await response.body?.cancel(); return local; }
    // Bound an untrusted provider response, including chunked responses.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let raw = "", bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 65536) return local;
        raw += decoder.decode(chunk.value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    const call = oneCall.parse(JSON.parse(raw)).choices[0].message.tool_calls[0].function;
    const tool = tools.find(candidate => candidate.name === call.name);
    if (!tool) return local;
    z.object({}).strict().parse(JSON.parse(call.arguments));
    return { name: tool.name, mode: "model" };
  } catch {
    return local;
  }
}
