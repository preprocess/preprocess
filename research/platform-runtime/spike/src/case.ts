import { DurableObject } from "cloudflare:workers";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { type AssistantMessage, fauxAssistantMessage, type FauxResponseFactory, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  type AfterToolsDecision,
  configure,
  type Conversation,
  createRegistry,
  defineDoc,
  defineEntry,
  defineExtension,
  defineTask,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  hookTask,
  type JsonObject,
  LiveDoc,
  type SubmissionId,
  type ToolExecutionApi,
  type Wake,
} from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { compile, type JsonSchema, obj, str, type Validator } from "@earendil-works/pi-schema";

import { CaseSandbox } from "./sandbox.ts";
import { services } from "./services.ts";

export type Env = { readonly CASE: DurableObjectNamespace<CaseObject> };

export type CaseToolSpec = {
  name: string;
  description: string;
  parameters: JsonObject;
  replay: "safe" | "unsafe";
};

export type ScriptStep = { tool: string; args: JsonObject } | { text: string };

export type StopWhen = "answer_valid" | "decided" | "never";

export type CaseSetup = {
  caseId: string;
  author: string;
  input: string;
  instructions: string;
  tools: CaseToolSpec[];
  answerSchema: JsonObject;
  files: { path: string; text: string }[];
  /** null: no turn limit. */
  maxTurns: number | null;
  stopWhen: StopWhen;
  /** What the scripted model does in the case's first run, one step per request. */
  script: ScriptStep[];
  modelDelayMs: number;
};

type CaseState = {
  status: "new" | "started";
  setup: CaseSetup | null;
  sandboxId: string | null;
  answer: { valid: boolean; errors: number; at: number } | null;
  decision: { decision: string; reason: string; at: number } | null;
};

export const CaseDoc = defineDoc<CaseState>({
  kind: "case.state",
  version: 1,
  scope: "session",
  initial: () => ({ status: "new", setup: null, sandboxId: null, answer: null, decision: null }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
});

export const AnswersDoc = defineDoc<{ value: JsonObject }>({
  kind: "case.answers",
  version: 1,
  scope: "session",
  initial: () => ({ value: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
});

export const CaseEvent = defineEntry<{ type: string; at: number; data: JsonValue }>("case.event");
export const CaseMessage = defineEntry<{ author: string; text: string }>("case.message");

export const ANSWER_PATH = "/workspace/answer.json";

const context = BACKGROUND_CONTEXT;
const encoder = new TextEncoder();

const STOP_WHEN: Record<StopWhen, (state: Readonly<CaseState>) => boolean> = {
  answer_valid: (state) => state.answer?.valid === true,
  decided: (state) => state.decision !== null,
  never: () => false,
};

const validators = new Map<string, Validator>();
const validatorFor = (schema: JsonObject): Validator => {
  const key = JSON.stringify(schema);
  let validator = validators.get(key);
  if (!validator) {
    validator = compile(schema as JsonSchema);
    validators.set(key, validator);
  }
  return validator;
};

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

const schemaOf = async (api: ToolExecutionApi) => {
  const setup = (await api.snapshot(CaseDoc, context))?.setup;
  if (!setup) throw new Error("The case has not started");
  return setup.answerSchema;
};

const Stop = defineTask<null, { phase: "stop" }, AfterToolsDecision>({
  name: "case.stop",
  version: 1,
  initial: () => ({ phase: "stop" }),
  phases: {
    stop: (_task, runtime, ctx) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { terminate: true } } }), ctx),
  },
  abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

/** Tools and policy every case gets: the answer schema tools, decide, and stopWhen. */
const Platform = defineExtension({
  name: "case.platform",
  tasks: [Stop],
  tools: [
    defineTool({
      name: "answer_schema_overview",
      description: `Summarize the JSON Schema that ${ANSWER_PATH} must match: its top-level fields, their types, and which are required.`,
      parameters: obj({}),
      replay: "safe",
      execute: async (_args, api) => {
        const schema = await schemaOf(api);
        const properties = (schema.properties ?? {}) as Record<string, JsonObject>;
        const required = new Set((schema.required ?? []) as string[]);
        const lines = Object.entries(properties).map(
          ([name, field]) => `- ${name}: ${String(field.type ?? "any")}${required.has(name) ? " (required)" : ""}`,
        );
        return text(`${lines.length} top-level fields\n${lines.join("\n")}`);
      },
    }),
    defineTool({
      name: "answer_schema_read",
      description: "Read part of the answer schema at a JSON Pointer, such as /properties/total.",
      parameters: obj({ pointer: str() }),
      replay: "safe",
      execute: async ({ pointer }, api) => {
        let node: JsonValue = await schemaOf(api);
        for (const raw of pointer.split("/").slice(1)) {
          const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
          node = node !== null && typeof node === "object" ? ((node as JsonObject)[key] ?? null) : null;
        }
        return text(JSON.stringify(node, null, 2));
      },
    }),
    defineTool({
      name: "answer_validate",
      description: `Validate ${ANSWER_PATH} against the answer schema and record it as the case's answer when it matches.`,
      parameters: obj({}),
      replay: "safe",
      execute: async (_args, api, ctx) => {
        if (!api.env) throw new Error("No sandbox");
        const schema = await schemaOf(api);
        let value: JsonValue;
        try {
          value = JSON.parse(getOrThrow(await api.env.readTextFile(ANSWER_PATH, ctx))) as JsonValue;
        } catch (error) {
          return { ...text(`Cannot read ${ANSWER_PATH}: ${(error as Error).message}`), isError: true };
        }
        const result = validatorFor(schema).validate(value);
        const errors = result.ok ? [] : result.errors;
        await api.commit(async (tx) => {
          const state = await tx.doc(CaseDoc);
          state.answer = { valid: result.ok, errors: errors.length, at: api.now() };
          if (result.ok) (await tx.doc(AnswersDoc)).value = value as JsonObject;
          await tx.appendEntry(CaseEvent, api.conversationId, {
            data: { type: "answer.validated", at: api.now(), data: { valid: result.ok, errors: errors.length } },
          });
        }, ctx);
        if (result.ok) return text("The answer matches the schema and is recorded.");
        return {
          ...text(errors.map((error) => `${error.path || "/"}: ${error.message}`).join("\n")),
          isError: true,
        };
      },
    }),
    defineTool({
      name: "decide",
      description: "Record the case's decision.",
      parameters: obj({ decision: str(), reason: str() }),
      execute: async ({ decision, reason }, api, ctx) => {
        await api.commit(async (tx) => {
          (await tx.doc(CaseDoc)).decision = { decision, reason, at: api.now() };
          await tx.appendEntry(CaseEvent, api.conversationId, {
            data: { type: "decision", at: api.now(), data: { decision, reason } },
          });
        }, ctx);
        return text(`Decision recorded: ${decision}`);
      },
    }),
  ],
  hooks: [
    hook(GenerationTask, {
      afterTools: async (_assistant, _results, api, ctx) => {
        const state = await api.snapshot(CaseDoc, ctx);
        if (!state?.setup || !STOP_WHEN[state.setup.stopWhen](state)) return undefined;
        return { tasks: [hookTask(Stop, null)] };
      },
    }),
  ],
});

/** The organization's tools for this case, under their own names, from the case's stored manifest. */
const caseTools = (setup: CaseSetup) =>
  defineExtension({
    name: "case.tools",
    tools: setup.tools.map((spec) =>
      defineTool({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        replay: spec.replay,
        execute: async (args, api) => {
          const result = await services.callTool({
            caseId: setup.caseId,
            tool: spec.name,
            args: args as JsonObject,
            idempotencyKey: String(api.taskId),
          });
          return text(JSON.stringify(result));
        },
      }),
    ),
  });

const lastUserText = (messages: readonly { role: string; content: unknown }[]): string => {
  const last = messages.findLast((message) => message.role === "user");
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  return (last.content as { type: string; text?: string }[])
    .map((part) => part.text ?? "")
    .join("");
};

export class CaseObject extends DurableObject<Env> {
  #harness!: Harness;
  #root!: Conversation;
  #registry = createRegistry();
  #faux = fauxProvider({ provider: "case", models: [{ id: "scripted", contextWindow: 200_000, maxTokens: 16_384 }] });
  #setup: CaseSetup | null = null;
  #sandboxId: string | null = null;
  #sandbox: CaseSandbox | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(() => this.#open());
  }

  async #open(): Promise<void> {
    const fallback = Date.now() + 60_000;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > fallback) await this.ctx.storage.setAlarm(fallback);
    const models = createModels();
    models.setProvider(this.#faux.provider);
    this.#faux.setResponses([this.#respond]);
    this.#registry.install(createCodingTools());
    this.#registry.install(Platform);
    this.#harness = await Harness.open(
      await openDurableObjectSqliteStorage(this.ctx.storage),
      {
        models,
        registry: this.#registry,
        settings: { compaction: { enabled: true, backgroundTokens: 0 } },
        env: () => this.#env(),
        onWake: (wake) => void this.#arm(wake).catch(() => this.ctx.abort("Alarm write failed")),
      },
      context,
    );
    const state = await this.#harness.snapshot(CaseDoc, context);
    if (state?.setup) this.#install(state.setup);
    this.#sandboxId = state?.sandboxId ?? null;
    this.#root = await this.#harness.root(context);
    await this.#arm(this.#harness.wake());
    this.#harness.resume();
  }

  override async alarm(): Promise<void> {
    await this.#arm({ ...this.#harness.wake(), active: true });
    this.#harness.resume();
  }

  async #arm(wake: Wake): Promise<void> {
    const heartbeat = wake.active ? Date.now() + 60_000 : undefined;
    const at = heartbeat === undefined || wake.at === undefined ? (heartbeat ?? wake.at) : Math.min(heartbeat, wake.at);
    if (at === undefined) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  #install(setup: CaseSetup): void {
    this.#setup = setup;
    this.#registry.install(caseTools(setup));
  }

  #sandboxOptions(known: string | null) {
    const setup = this.#setup;
    return {
      api: services.sandbox,
      caseId: setup?.caseId ?? this.ctx.id.toString(),
      known,
      files: () => (setup?.files ?? []).map((file) => ({ path: file.path, data: encoder.encode(file.text) })),
      remember: async (id: string) => {
        this.#sandboxId = id;
        await this.#harness.commit(async (tx) => {
          (await tx.doc(CaseDoc)).sandboxId = id;
        }, context);
      },
    };
  }

  async #env(): Promise<CaseSandbox> {
    services.envBuilds++;
    if (services.envMode === "case") {
      this.#sandbox ??= new CaseSandbox(this.#sandboxOptions(this.#sandboxId));
      return this.#sandbox;
    }
    const env = new CaseSandbox(this.#sandboxOptions(null));
    const id = await env.sandbox();
    if (services.perBuildTrips === 3) await services.sandbox.run(id, "true", { onStdout() {}, onStderr() {} });
    return env;
  }

  #respond: FauxResponseFactory = async (request) => {
    this.#faux.appendResponses([this.#respond]);
    const setup = this.#setup;
    if (setup && setup.modelDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, setup.modelDelayMs));
    const messages = request.messages as readonly { role: string; content: unknown }[];
    const users = messages.filter((message) => message.role === "user").length;
    const since = messages.length - 1 - messages.findLastIndex((message) => message.role === "user");
    const turn = messages.slice(messages.length - since).filter((message) => message.role === "assistant").length;
    if (!setup || users > 1) return fauxAssistantMessage(`Noted: ${lastUserText(messages)}`);
    const step = setup.script[turn];
    if (!step) return fauxAssistantMessage("Done.");
    if ("text" in step) return fauxAssistantMessage(step.text);
    return fauxAssistantMessage(fauxToolCall(step.tool, step.args), { stopReason: "toolUse" }) as AssistantMessage;
  };

  /** Store the case and admit its first input in one commit. */
  async start(setup: CaseSetup): Promise<SubmissionId> {
    this.#install(setup);
    await this.#arm({ ...this.#harness.wake(), active: true });
    return this.#harness.commit(async (tx) => {
      const state = await tx.doc(CaseDoc);
      if (state.setup !== null && state.setup.caseId !== setup.caseId) throw new Error("Another case lives here");
      state.status = "started";
      state.setup = setup;
      await configure(tx, this.#root.id, {
        model: { provider: "case", modelId: "scripted" },
        instructions: setup.instructions,
        cwd: "/workspace",
        maxTurns: setup.maxTurns,
      });
      const id = await this.#root.admit(tx, {
        type: "input",
        requestId: `start:${setup.caseId}`,
        content: `${setup.author}: ${setup.input}`,
        entry: { kind: CaseMessage.kind, data: { author: setup.author, text: setup.input } },
      });
      await tx.appendEntry(CaseEvent, this.#root.id, { data: { type: "case.started", at: Date.now(), data: null } });
      return id;
    }, context);
  }

  /** A person's message in the case's thread, during a run or after it. */
  async message(author: string, message: string, whenBusy: "steer" | "followUp" = "followUp"): Promise<SubmissionId> {
    await this.#arm({ ...this.#harness.wake(), active: true });
    const submission = await this.#root.submit(
      {
        type: "input",
        content: `${author}: ${message}`,
        entry: { kind: CaseMessage.kind, data: { author, text: message } },
        whenBusy,
      },
      context,
    );
    return submission.id;
  }

  async wait(submissionId: SubmissionId): Promise<{ status: string; reason: string | null }> {
    const submission = await this.#harness.submission(submissionId, context);
    if (!submission) throw new Error(`No submission ${submissionId}`);
    const settled = await submission.wait(context);
    return { status: settled.status, reason: "reason" in settled ? String(settled.reason) : null };
  }

  async view() {
    const [state, answers, live, page] = await Promise.all([
      this.#harness.snapshot(CaseDoc, context),
      this.#harness.snapshot(AnswersDoc, context),
      this.#harness.snapshot(LiveDoc, this.#root.id, context),
      this.#root.entries({ order: "ascending" }, 1000, undefined, context),
    ]);
    return {
      state: state ?? null,
      answerFields: Object.keys(answers?.value ?? {}).length,
      runFailure: live?.runFailure ? JSON.parse(JSON.stringify(live.runFailure)) : null,
      running: live?.run !== undefined,
      entries: page.items.map((entry) => {
        const message = entry.model?.[0] as
          | { role?: string; toolName?: string; isError?: boolean; content?: unknown }
          | undefined;
        return {
          kind: entry.kind,
          data: entry.data ?? null,
          role: message?.role ?? null,
          text: message ? JSON.stringify(message.content ?? null).slice(0, 400) : null,
          toolName: message?.toolName ?? null,
          isError: message?.isError ?? null,
        };
      }),
      modelCalls: this.#faux.state.callCount,
    };
  }

  /** A commit that writes case state, admits an input and appends an event, then throws. */
  async atomicity() {
    const failed = await this.#harness
      .commit(async (tx) => {
        (await tx.doc(CaseDoc)).decision = { decision: "probe", reason: "rolled back", at: 0 };
        await this.#root.admit(tx, { type: "input", content: "probe", requestId: "probe" });
        await tx.appendEntry(CaseEvent, this.#root.id, { data: { type: "probe", at: 0, data: null } });
        throw new Error("rolled back");
      }, context)
      .then(
        () => null,
        (error: Error) => error.message,
      );
    const after = await this.#harness.commit(async (tx) => ({
      decision: (await tx.doc(CaseDoc)).decision?.decision ?? null,
      submission: (await tx.submissionByRequest(this.#root.id, "probe"))?.id ?? null,
    }), context);
    const events = (await this.#root.entries({ order: "ascending" }, 1000, undefined, context)).items.filter(
      (entry) => CaseEvent.is(entry) && entry.data.type === "probe",
    ).length;
    return { failed, ...after, events };
  }

  async appendEvents(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      await this.#harness.commit(async (tx) => {
        await tx.appendEntry(CaseEvent, this.#root.id, { data: { type: "bench", at: Date.now(), data: { i } } });
      }, context);
    }
  }

  async writeAnswers(value: JsonObject): Promise<void> {
    await this.#harness.commit(async (tx) => {
      (await tx.doc(AnswersDoc)).value = value;
    }, context);
  }

  async updateAnswer(key: string, value: JsonValue): Promise<void> {
    await this.#harness.commit(async (tx) => {
      (await tx.doc(AnswersDoc)).value[key] = value;
    }, context);
  }

  async readAnswers(): Promise<number> {
    return Object.keys((await this.#harness.snapshot(AnswersDoc, context))?.value ?? {}).length;
  }

  async ping(): Promise<number> {
    return Date.now();
  }

  async databaseBytes(): Promise<number> {
    return this.ctx.storage.sql.databaseSize;
  }
}
