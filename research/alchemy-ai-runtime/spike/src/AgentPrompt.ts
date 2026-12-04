import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as Effect from "effect/Effect";
import type { Meta } from "./meta.ts";

/**
 * The prompt sections and hooks CaseRuntime installs today with
 * defineExtension: the agent's own instructions, read from the stored
 * manifest per request, and stopWhen as an afterTool hook that ends the run
 * with Pi's control.terminate once the answer file parses.
 */
export class AgentPrompt extends Pi.Extension<AgentPrompt>()("agent", {}) {}

export const AgentPromptLive = AgentPrompt.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return {
      sections: {
        agent: () =>
          state.storage.get<Meta>("meta").pipe(
            Effect.map((meta) => meta?.manifest.instructions),
            Effect.orDie,
          ),
      },
      hooks: {
        afterTool: (call, result) =>
          Effect.sync(() => {
            const args = call.arguments as { path?: string; content?: string };
            if (call.name !== "workspace_write" || args.path !== "/workspace/answer.json") return undefined;
            try {
              JSON.parse(args.content ?? "");
            } catch {
              return undefined;
            }
            console.log("AgentPrompt: stopWhen holds (answer file parses); terminating the run");
            return { ...result, control: { terminate: true } };
          }),
      },
    };
  }),
);
