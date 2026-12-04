import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { McpClient } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { loadDeployment, type Meta } from "./meta.ts";

/**
 * The case's customer tools, as one MCP server the harness lists at compile
 * time. Which tools it has is decided at run time: the harness builds this
 * client when the instance first opens Pi, and asks it for its tools then.
 * The client reads the manifest the case stored at start and runs each call
 * in the deployment's Dynamic Worker. Nothing goes over the network: it is an
 * in-process McpClient, not a real MCP transport.
 *
 * The model sees the tools as mcp__case__<name>.
 */
export class CaseTools extends AI.McpServer<CaseTools>()("case") {}

const unsupported = (what: string) => () => Effect.die(new Error(`CaseTools: ${what} is not served`));

export const CaseToolsLive = Layer.unwrap(
  Effect.gen(function* () {
    // Bound here, in the object's outer Effect, so the plan declares them.
    const loader = yield* Cloudflare.WorkerLoader("LOADER");
    const state = yield* Cloudflare.DurableObjectState;
    return CaseTools.layer(
      Layer.effect(
        McpClient.McpClient,
        // Built when the instance opens Pi: the runtime context exists here.
        Effect.gen(function* () {
          const meta = yield* state.storage.get<Meta>("meta");
          const tools = meta?.manifest.tools ?? [];
          yield* Effect.log(`CaseTools: listing ${tools.length} tools from the stored manifest: ${tools.map((t) => t.name).join(", ")}`);
          return {
            ["~effect/ai/McpClient"]: "~effect/ai/McpClient",
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "preprocess-case", version: "0.0.0" },
            listTools: () =>
              Effect.succeed(
                tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  inputSchema: tool.inputSchema,
                  // MCP's own hint; Alchemy does not map it to Pi's replay yet.
                  annotations: { readOnlyHint: !tool.sideEffects },
                })),
              ),
            callTool: ({ tool, arguments: input }: { tool: { name: string }; arguments?: unknown }) =>
              Effect.gen(function* () {
                const current = (yield* state.storage.get<Meta>("meta"))!;
                const worker = yield* loadDeployment(loader, current.code);
                const response = yield* Effect.promise(() =>
                  worker.raw.fetch(`http://agent/tools/${tool.name}`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(input ?? {}),
                  }),
                );
                const body = (yield* Effect.promise(() => response.json() as Promise<unknown>)) as { text: string; isError?: boolean };
                yield* Effect.log(`CaseTools: ${tool.name}(${JSON.stringify(input)}) -> ${body.text}`);
                return { content: [{ type: "text", text: body.text }], ...(body.isError ? { isError: true } : {}) };
              }),
            listToolsWithCacheHint: unsupported("listToolsWithCacheHint"),
            listPrompts: unsupported("listPrompts"),
            getPrompt: unsupported("getPrompt"),
            listResources: unsupported("listResources"),
            readResource: unsupported("readResource"),
            listSkills: unsupported("listSkills"),
            getSkill: unsupported("getSkill"),
            readResourceDirectory: unsupported("readResourceDirectory"),
            readSkillResource: unsupported("readSkillResource"),
          } as unknown as McpClient.McpClient;
        }).pipe(Effect.orDie),
      ),
    );
  }),
);
