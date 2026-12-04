import { abortAllDurableObjects, runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

import type { CaseObject, CaseSetup, Env } from "../src/case.ts";
import { services } from "../src/services.ts";

/** The object's RPC methods, typed directly: Rpc.Stub's mapping of view()'s JSON types is too deep for tsc. */
type CaseStub = Pick<CaseObject, "start" | "message" | "wait" | "view" | "atomicity">;
const CASE = {
  getByName: (name: string) => (env as unknown as Env).CASE.getByName(name) as unknown as CaseStub & DurableObjectStub,
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out");
    await sleep(10);
  }
};

const answerSchema = {
  type: "object",
  properties: { vendor: { type: "string" }, total: { type: "number" } },
  required: ["vendor", "total"],
  additionalProperties: false,
};

const setup = (caseId: string, overrides: Partial<CaseSetup> = {}): CaseSetup => ({
  caseId,
  author: "ana@acme.test",
  input: "Extract the vendor and the total from the invoice.",
  instructions: "You process invoices. Write the answer to /workspace/answer.json and validate it.",
  tools: [
    {
      name: "lookup_vendor",
      description: "Find a vendor in the ERP.",
      parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      replay: "safe",
    },
  ],
  answerSchema,
  files: [{ path: "invoice.txt", text: "ACME Corp\nTotal: 1200.50\n" }],
  maxTurns: 100,
  stopWhen: "answer_valid",
  script: [{ text: "Done." }],
  modelDelayMs: 0,
  ...overrides,
});

const write = (content: unknown) => ({
  tool: "write",
  args: { path: "/workspace/answer.json", content: JSON.stringify(content) },
});

beforeEach(() => {
  services.sandbox.reset();
  services.envMode = "case";
  services.toolDelayMs = 0;
  services.toolCalls.length = 0;
});

describe("a case object on pi-durable", () => {
  it("works a case to a valid answer and stops when stopWhen holds", async () => {
    const stub = CASE.getByName("answer");
    const id = await stub.start(
      setup("case_answer", {
        script: [
          { tool: "read", args: { path: "/workspace/files/invoice.txt" } },
          { tool: "lookup_vendor", args: { name: "ACME Corp" } },
          write({ vendor: "ACME Corp", total: "1200.50" }),
          { tool: "answer_validate", args: {} },
          write({ vendor: "ACME Corp", total: 1200.5 }),
          { tool: "answer_validate", args: {} },
          { text: "Never requested: stopWhen ends the run after the valid answer." },
        ],
      }),
    );
    expect(await stub.wait(id)).toEqual({ status: "done", reason: null });
    const view = await stub.view();
    expect(view.modelCalls).toBe(6);
    expect(view.state?.answer?.valid).toBe(true);
    expect(view.answerFields).toBe(2);
    const results = view.entries.filter((entry) => entry.role === "toolResult");
    expect(results.map((entry) => [entry.toolName, entry.isError])).toEqual([
      ["read", false],
      ["lookup_vendor", false],
      ["write", false],
      ["answer_validate", true],
      ["write", false],
      ["answer_validate", false],
    ]);
    expect(results[0]!.text).toContain("Total: 1200.50");
    expect(results[3]!.text).toContain("/total");
    expect(services.toolCalls).toEqual([
      { caseId: "case_answer", tool: "lookup_vendor", args: { name: "ACME Corp" }, idempotencyKey: expect.any(String) },
    ]);
    const events = view.entries.filter((entry) => entry.kind === "case.event").map((entry) => (entry.data as { type: string }).type);
    expect(events).toEqual(["case.started", "answer.validated", "answer.validated"]);
    expect(Object.fromEntries(services.sandbox.calls)).toMatchObject({ list: 1, create: 1, "commands.run": 1 });
  });

  it("never creates a sandbox for a case that does not touch it", async () => {
    const stub = CASE.getByName("no-sandbox");
    const id = await stub.start(setup("case_no_sandbox", { stopWhen: "never" }));
    expect((await stub.wait(id)).status).toBe("done");
    expect(services.sandbox.totalCalls).toBe(0);
    expect((await stub.view()).state?.sandboxId).toBeNull();
  });

  it("keeps the case's files read-only", async () => {
    const stub = CASE.getByName("read-only");
    const id = await stub.start(
      setup("case_read_only", {
        stopWhen: "never",
        script: [{ tool: "write", args: { path: "/workspace/files/invoice.txt", content: "forged" } }],
      }),
    );
    await stub.wait(id);
    const result = (await stub.view()).entries.find((entry) => entry.toolName === "write");
    expect(result?.isError).toBe(true);
    expect(result?.text).toContain("ermission denied");
  });

  it("ends a run at the turn limit", async () => {
    const stub = CASE.getByName("turn-limit");
    const id = await stub.start(
      setup("case_turn_limit", {
        maxTurns: 2,
        stopWhen: "never",
        script: Array.from({ length: 5 }, () => ({ tool: "bash", args: { command: "echo working" } })),
      }),
    );
    expect(await stub.wait(id)).toEqual({ status: "unanswered", reason: "turn_limit" });
    const view = await stub.view();
    expect(view.modelCalls).toBe(2);
    expect(view.runFailure).toMatchObject({ reason: "turn_limit" });
  });

  it("records a decision and stops when the case is decided", async () => {
    const stub = CASE.getByName("decide");
    const id = await stub.start(
      setup("case_decide", {
        stopWhen: "decided",
        script: [
          { tool: "decide", args: { decision: "approve", reason: "Vendor and total match the PO." } },
          { text: "Never requested." },
        ],
      }),
    );
    expect((await stub.wait(id)).status).toBe("done");
    const view = await stub.view();
    expect(view.state?.decision).toMatchObject({ decision: "approve" });
    expect(view.modelCalls).toBe(1);
  });

  it("lets people chat in the case's thread after the run, with their names", async () => {
    const stub = CASE.getByName("chat");
    const first = await stub.start(setup("case_chat", { stopWhen: "never" }));
    await stub.wait(first);
    const second = await stub.message("bo@acme.test", "Why that total?");
    expect((await stub.wait(second)).status).toBe("done");
    const view = await stub.view();
    expect(view.entries.filter((entry) => entry.kind === "case.message").map((entry) => entry.data)).toEqual([
      { author: "ana@acme.test", text: "Extract the vendor and the total from the invoice." },
      { author: "bo@acme.test", text: "Why that total?" },
    ]);
    expect(view.entries.at(-1)?.text).toContain("Noted: bo@acme.test: Why that total?");
  });

  it("steers a running case with a person's message", async () => {
    const stub = CASE.getByName("steer");
    const first = await stub.start(
      setup("case_steer", {
        stopWhen: "never",
        modelDelayMs: 100,
        script: Array.from({ length: 5 }, () => ({ tool: "bash", args: { command: "echo working" } })),
      }),
    );
    await sleep(30);
    const steer = await stub.message("bo@acme.test", "Stop and summarize.", "steer");
    expect((await stub.wait(first)).status).toBe("done");
    expect((await stub.wait(steer)).status).toBe("done");
    const view = await stub.view();
    expect(view.modelCalls).toBe(2);
    expect(view.entries.at(-1)?.text).toContain("Noted: bo@acme.test: Stop and summarize.");
  });

  it("commits case state, an admitted input and an event together or not at all", async () => {
    const stub = CASE.getByName("atomic");
    await stub.wait(await stub.start(setup("case_atomic", { stopWhen: "never" })));
    expect(await stub.atomicity()).toEqual({ failed: "rolled back", decision: null, submission: null, events: 0 });
  });

  it("isolates an E2B outage to the tool call that needed the sandbox", async () => {
    services.sandbox.reset({ down: true });
    const stub = CASE.getByName("outage");
    const id = await stub.start(
      setup("case_outage", {
        stopWhen: "never",
        script: [{ tool: "bash", args: { command: "cat /workspace/files/invoice.txt" } }, { text: "Done." }],
      }),
    );
    expect((await stub.wait(id)).status).toBe("done");
    const result = (await stub.view()).entries.find((entry) => entry.toolName === "bash");
    expect(result?.isError).toBe(true);
    expect(result?.text).toContain("E2B unavailable");
  });

  for (const replay of ["safe", "unsafe"] as const) {
    it(`resumes after a crash from its alarm, rerunning a ${replay === "safe" ? "replay-safe" : "replay-unsafe"} tool ${replay === "safe" ? "with its idempotency key" : "never"}`, async () => {
      services.sandbox.reset({ idlePauseMs: 50 });
      services.toolDelayMs = 300;
      const name = `crash-${replay}`;
      let stub = CASE.getByName(name);
      const base = setup(`case_crash_${replay}`, { stopWhen: "never" });
      const id = await stub.start({
        ...base,
        tools: base.tools.map((tool) => ({ ...tool, replay })),
        script: [
          { tool: "read", args: { path: "/workspace/files/invoice.txt" } },
          { tool: "lookup_vendor", args: { name: "ACME Corp" } },
          { tool: "bash", args: { command: "cat /workspace/files/invoice.txt" } },
          { text: "Done." },
        ],
      });
      await until(() => services.toolCalls.length === 1);
      await abortAllDurableObjects();
      services.toolDelayMs = 0;
      await sleep(100);
      stub = CASE.getByName(name);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect((await stub.wait(id)).status).toBe("done");
      const view = await stub.view();
      const lookup = view.entries.find((entry) => entry.toolName === "lookup_vendor");
      if (replay === "safe") {
        expect(services.toolCalls).toHaveLength(2);
        expect(services.toolCalls[1]!.idempotencyKey).toBe(services.toolCalls[0]!.idempotencyKey);
        expect(lookup?.isError).toBe(false);
      } else {
        expect(services.toolCalls).toHaveLength(1);
        expect(lookup?.isError).toBe(true);
      }
      expect(view.entries.find((entry) => entry.toolName === "bash")?.text).toContain("Total: 1200.50");
      expect(Object.fromEntries(services.sandbox.calls)).toMatchObject({ list: 1, create: 1, connect: 1 });
      expect(services.sandbox.resumes).toBeGreaterThanOrEqual(1);
    });
  }
});
