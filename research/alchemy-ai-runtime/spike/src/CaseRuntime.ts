import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AgentPrompt, AgentPromptLive } from "./AgentPrompt.ts";
import { CaseTools, CaseToolsLive } from "./CaseTools.ts";
import { loadDeployment, type Manifest, type Meta } from "./meta.ts";
import { Scripted, ScriptedLive } from "./model.ts";
import { MockSandboxes, readCommand, writeCommand } from "./sandbox.ts";

/** Pi calls that take a Chord context, as @alchemy.run/pi runs them internally. */
const pi = <A>(call: (context: typeof BACKGROUND_CONTEXT) => Promise<A>) =>
  Effect.tryPromise((signal) => call(withAbortSignal(signal, BACKGROUND_CONTEXT)));

/**
 * One case, as apps/runtime's CaseRuntime is today: a Durable Object that
 * owns the case's Pi conversation in its SQLite. Built on @alchemy.run/pi.
 */
export default class CaseRuntime extends Cloudflare.DurableObject<CaseRuntime>()(
  "CaseRuntime",
  Effect.gen(function* () {
    const loader = yield* Cloudflare.WorkerLoader("LOADER");
    const state = yield* Cloudflare.DurableObjectState;
    const sandboxKey = (call: { conversationId: string }) =>
      `case-${String(state.id ?? "local").slice(-12)}-${call.conversationId}`;

    // Platform tools are static: declared once, like schema_* and decide today.
    const WorkspaceWrite = AI.Tool(
      "workspace_write",
      {
        description: "Write a file in the case's workspace.",
        parameters: Schema.Struct({ path: Schema.String, content: Schema.String }),
        success: Schema.Struct({ bytes: Schema.Number }),
      },
      ({ path, content }) =>
        Effect.gen(function* () {
          const sandbox = yield* MockSandboxes.open(sandboxKey(yield* AI.ToolCall));
          yield* sandbox.exec(writeCommand(path, content));
          return { bytes: content.length };
        }).pipe(Effect.orDie),
    );
    const WorkspaceRead = AI.Tool(
      "workspace_read",
      {
        description: "Read a file in the case's workspace.",
        parameters: Schema.Struct({ path: Schema.String }),
        success: Schema.String,
      },
      ({ path }) =>
        Effect.gen(function* () {
          const sandbox = yield* MockSandboxes.open(sandboxKey(yield* AI.ToolCall));
          return (yield* sandbox.exec(readCommand(path))).stdout ?? "";
        }).pipe(Effect.orDie),
    );

    const harness = yield* Pi.Harness({
      models: [Scripted],
      // CaseTools is one name here; its tools are known only when an instance opens.
      tools: [CaseTools, WorkspaceWrite, WorkspaceRead],
      extensions: [AgentPrompt],
      // Chip's one big compaction: no background compaction, one large reserve.
      settings: { compaction: { backgroundTokens: 0, reserveTokens: 65_536, keepRecentTokens: 8_192 } },
    });

    return Effect.gen(function* () {
      const root = Effect.gen(function* () {
        const id = yield* state.storage.get<number>("root");
        const conversation = id === undefined ? undefined : yield* harness.conversation(id as ConversationId);
        if (conversation === undefined) return yield* Effect.die(new Error("case has not started"));
        return conversation;
      });
      return {
        /** startCase: fetch the manifest from the deployment, store it, root the conversation, run. */
        start: Effect.fn(function* (code: string, text: string) {
          const worker = yield* loadDeployment(loader, code);
          const manifest = (yield* Effect.promise(async () =>
            (await worker.raw.fetch("http://agent/manifest")).json(),
          )) as Manifest;
          yield* state.storage.put("meta", { code, manifest } satisfies Meta);
          // The deployer's turn limit; null is no limit (Alchemy's default is 100).
          const conversation = yield* harness.root({ maxTurns: manifest.maxTurns });
          yield* state.storage.put("root", conversation.id);
          const submission = yield* conversation.submit({ type: "input", content: text, requestId: "case-start" });
          const settled = yield* submission.wait;
          const agent = yield* conversation.agent;
          return {
            status: settled.status,
            failure: (settled as { failure?: unknown }).failure ?? null,
            maxTurns: agent.maxTurns ?? null,
            enabledTools: [...agent.tools, ...agent.callable].map((tool) => tool.name).sort(),
          };
        }, Effect.orDie),
        /** Start without waiting for the run, so a test can kill the instance mid-run. */
        begin: Effect.fn(function* (code: string, text: string) {
          const worker = yield* loadDeployment(loader, code);
          const manifest = (yield* Effect.promise(async () =>
            (await worker.raw.fetch("http://agent/manifest")).json(),
          )) as Manifest;
          yield* state.storage.put("meta", { code, manifest } satisfies Meta);
          const conversation = yield* harness.root({ maxTurns: manifest.maxTurns });
          yield* state.storage.put("root", conversation.id);
          const submission = yield* conversation.submit({ type: "input", content: text, requestId: "case-start" });
          return { submission: submission.id };
        }, Effect.orDie),
        /** How far the run got: the context's length and its last message's role. */
        status: Effect.fn(function* () {
          const conversation = yield* root;
          const { messages } = yield* conversation.context;
          return { messages: messages.length, last: messages.at(-1)?.role ?? null };
        }, Effect.orDie),
        /** A person's message into the same thread, with its author on the entry (multiplayer). */
        message: Effect.fn(function* (author: string, text: string, requestId: string) {
          const conversation = yield* root;
          const raw = yield* conversation.raw;
          const submission = yield* pi((context) =>
            raw.submit(
              {
                type: "input",
                content: text,
                requestId,
                whenBusy: "followUp",
                entry: { kind: "preprocess.message", data: { author } },
              },
              context,
            ),
          );
          const settled = yield* pi((context) => submission.wait(context));
          return { status: settled.status };
        }, Effect.orDie),
        /** Kill this instance; the next call builds a new one, which lists the case's tools again. */
        crash: () => state.abort("crash"),
        /** The transcript as stored: entry kinds, authors, and the model's messages. */
        transcript: Effect.fn(function* () {
          const conversation = yield* root;
          const entries = yield* conversation.entries({ limit: 200 });
          return entries.map((entry) => ({
            id: entry.id,
            kind: entry.kind,
            data: (entry as { data?: unknown }).data ?? null,
            messages: (entry.model ?? []).map((message) => ({
              role: message.role,
              text:
                typeof message.content === "string"
                  ? message.content
                  : message.content
                      .map((part: any) =>
                        part.type === "text"
                          ? part.text
                          : part.type === "toolCall"
                            ? `[call ${part.name} ${JSON.stringify(part.arguments)}]`
                            : "",
                      )
                      .join(""),
            })),
          }));
        }, Effect.orDie),
      };
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(ScriptedLive, CaseToolsLive, AgentPromptLive, PiCloudflare.DurableObjectStorage),
    ),
  ),
) {}
