import * as AI from "@alchemy.run/ai";
import { LanguageModel } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/**
 * A stand-in model with no API key: it plays a fixed script, so the spike
 * runs offline. It calls the two run-time tools, then the sandbox tool, and
 * answers. It reads the tools it was offered from the request, which is the
 * evidence that run-time registration reached the model.
 */
export class Scripted extends AI.Model<Scripted>()("scripted") {}

const usage = { inputTokens: { total: 100 }, outputTokens: { total: 20 } };

const call = (id: string, name: string, params: unknown) => [
  { type: "tool-call", id, name, params },
  { type: "finish", reason: "tool-calls", usage },
];
const say = (text: string) => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  { type: "finish", reason: "stop", usage },
];

const script = (options: LanguageModel.ProviderOptions) => {
  const messages = options.prompt.content;
  const offered = options.tools.map((tool) => tool.name).sort();
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  const results = messages.slice(lastUser).filter((message) => message.role === "tool").length;
  const users = messages.filter((message) => message.role === "user").length;
  const system = messages.find((message) => message.role === "system");
  console.log(`Scripted model: request with ${messages.length} messages; tools offered: ${offered.join(", ")}; system prompt: ${JSON.stringify(String(system?.content ?? "").slice(0, 90))}`);
  if (users > 1) {
    const text = messages[lastUser]!.content;
    return say(`Follow-up seen: ${JSON.stringify(text)}`);
  }
  switch (results) {
    case 0: {
      const first = JSON.stringify(messages[lastUser]!.content);
      return call("c1", "mcp__case__lookup_invoice", { number: first.includes("SLOW") ? "SLOW-1" : "INV-7" });
    }
    case 1:
      return offered.includes("mcp__case__convert_currency")
        ? call("c2", "mcp__case__convert_currency", { amount: 1200, from: "EUR", to: "USD" })
        : call("c2", "mcp__case__tax_rate", { amount: 1200, from: "DE", to: "DE" });
    case 2:
      return call("c3", "workspace_write", {
        path: "/workspace/answer.json",
        content: JSON.stringify({ invoice: "INV-7", totalUsd: 1296 }),
      });
    default:
      // Never reached when stopWhen ends the run after the answer file.
      return say(`Done. Tools offered: ${offered.join(", ")}`);
  }
};

export const ScriptedLive = Scripted.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) => Effect.succeed(script(options) as never),
      streamText: (options) => Stream.fromIterable(script(options) as never),
    }),
  ),
  // Each model's real limits, as R3 in the pi-durable deep dive asks.
  { contextWindow: 262_144, maxTokens: 32_768 },
);
