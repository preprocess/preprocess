// Run capture stores each model request's change since the previous request
// and gives every read the whole context back (version 1's shape).

import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import {
  CAPTURE_FORMAT,
  CAPTURE_VERSION,
  captureKey,
  expandContexts,
  type CaptureEvent,
  type RunCapture,
} from "../src/capture.ts";
import type { CaseRuntime, CaseView } from "../src/case-runtime.ts";
import type { CaseKey, StartCase } from "../src/env.ts";
import { deploy } from "./deploy.ts";
// Bundled by vitest.config.ts, as the deploy command uploads it.
import sampleAgent from "./dist/sample-agent.js?raw";

const runtime = (exports as unknown as { default: unknown }).default as {
  startCase(start: StartCase): Promise<CaseView>;
  getCase(c: CaseKey): Promise<CaseView>;
  readCapture(c: CaseKey): Promise<RunCapture | null>;
};

const msg = (text: string) => ({ role: "user", content: text });
let seq = 0;
const request = (data: Record<string, unknown>): CaptureEvent => ({
  seq: ++seq,
  at: "2026-12-03T00:00:00.000Z",
  kind: "model.request",
  data: { turn: seq, model: "m", ...data },
});
const delta = (from: number, ...texts: string[]) =>
  request({ delta: { from, messages: texts.map(msg) } });
const contexts = (events: CaptureEvent[]) =>
  expandContexts(events)
    .filter((e) => e.kind === "model.request")
    .map((e) => {
      expect(e.data.delta).toBeUndefined();
      return (
        e.data.context as { messages: { content: string }[] }
      ).messages.map((m) => m.content);
    });

describe("expandContexts", () => {
  it("rebuilds each request's whole context from appended messages", () => {
    const response: CaptureEvent = {
      seq: 99,
      at: "2026-12-03T00:00:00.000Z",
      kind: "model.response",
      data: { turn: 1 },
    };
    const events = [
      delta(0, "sys", "a"),
      response,
      delta(2, "b", "c"),
      delta(4, "d"),
    ];
    expect(contexts(events)).toEqual([
      ["sys", "a"],
      ["sys", "a", "b", "c"],
      ["sys", "a", "b", "c", "d"],
    ]);
    expect(expandContexts(events)[1]).toBe(response);
  });

  it("repeats the context for a request that changed nothing", () => {
    expect(contexts([delta(0, "a", "b"), delta(2)])).toEqual([
      ["a", "b"],
      ["a", "b"],
    ]);
  });

  it("starts again from a request that rewrote earlier messages", () => {
    expect(
      contexts([
        delta(0, "a", "b", "c"),
        delta(0, "summary", "c"),
        delta(2, "d"),
      ]),
    ).toEqual([
      ["a", "b", "c"],
      ["summary", "c"],
      ["summary", "c", "d"],
    ]);
  });

  it("keeps requests that stored their whole context", () => {
    const whole = request({ context: { messages: [msg("a"), msg("b")] } });
    const events = [whole, delta(2, "c")];
    expect(expandContexts(events)[0]).toBe(whole);
    expect(contexts(events)).toEqual([
      ["a", "b"],
      ["a", "b", "c"],
    ]);
  });
});

describe("readCapture", () => {
  it("returns every request's whole context", async () => {
    const key = {
      organizationId: "org_delta",
      agentId: "agt_delta",
      caseId: "case_delta",
    };
    const stored: RunCapture = {
      format: CAPTURE_FORMAT,
      version: CAPTURE_VERSION,
      ...key,
      deploymentId: "dep_1",
      sdkVersion: "0.1.0",
      model: "m",
      status: "completed",
      usage: {
        input: 0,
        output: 0,
        costMicroUsd: 0,
        charges: { model: 0, decide: 0, ocr: 0 },
      },
      events: [delta(0, "a"), delta(1, "b")],
    };
    await env.RUNS.put(captureKey(key), JSON.stringify(stored));
    const read = await runtime.readCapture(key);
    expect(read?.events.map((e) => e.data.context)).toEqual([
      { messages: [msg("a")] },
      { messages: [msg("a"), msg("b")] },
    ]);
  });
});

describe("a case's model requests", () => {
  it("store what changed since the previous request, and read whole", async () => {
    const key = {
      organizationId: "org_delta",
      agentId: "agt_delta",
      caseId: "case_run",
    };
    const { bundleHash } = await deploy(
      { ...key, deploymentId: "dep_1" },
      sampleAgent,
      { ERP_TOKEN: "erp-test" },
    );
    await runtime.startCase({
      ...key,
      deploymentId: "dep_1",
      bundleHash,
      network: { allow: [], block: [] },
      input: { text: "Check stock for SKU A1 and its carrier status." },
    });
    let view = await runtime.getCase(key);
    for (let i = 0; i < 100 && view.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      view = await runtime.getCase(key);
    }
    expect(view.status).toBe("completed");

    const stored = await (await env.RUNS.get(
      view.captureKey,
    ))!.json<RunCapture>();
    const deltas = stored.events
      .filter((e) => e.kind === "model.request")
      .map((e) => {
        expect(e.data.context).toBeUndefined();
        return e.data.delta as { from: number; messages: unknown[] };
      });
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas[0]!.from).toBe(0);
    for (const delta of deltas.slice(1)) expect(delta.from).toBeGreaterThan(0);

    const read = await runtime.readCapture(key);
    const whole = read!.events
      .filter((e) => e.kind === "model.request")
      .map((e) => (e.data.context as { messages: unknown[] }).messages);
    expect(view.capture.filter((e) => e.kind === "model.request")).toEqual(
      read!.events.filter((e) => e.kind === "model.request"),
    );
    whole.forEach((messages, i) => {
      expect(messages.length).toBe(
        deltas[i]!.from + deltas[i]!.messages.length,
      );
      if (i > 0)
        expect(messages.slice(0, deltas[i]!.from)).toEqual(
          whole[i - 1]!.slice(0, deltas[i]!.from),
        );
    });
    expect(whole.at(-1)!.length).toBeGreaterThan(whole[0]!.length);
  });

  it("keep two images read in one round, past SQLite's 8 MiB row", async () => {
    const object = env.CASE_RUNTIME.getByName("org_delta:agt_delta:case_run");
    const image = (n: number) => ({
      role: "toolResult",
      toolCallId: `call_${n}`,
      content: [
        {
          type: "image",
          data: String(n).repeat(4_700_000),
          mimeType: "image/png",
        },
      ],
    });
    const requests = await runInDurableObject(
      object,
      (instance: CaseRuntime) => {
        const before = instance
          .view()
          .capture.filter((e) => e.kind === "model.request");
        const from = (before.at(-1)!.data.context as { messages: unknown[] })
          .messages.length;
        (
          instance as unknown as {
            record(
              kind: string,
              data: Record<string, unknown>,
              messages: unknown[],
            ): void;
          }
        ).record("model.request", { turn: 99, delta: { from } }, [
          image(1),
          image(2),
        ]);
        return instance
          .view()
          .capture.filter((e) => e.kind === "model.request")
          .map((e) => (e.data.context as { messages: unknown[] }).messages);
      },
    );
    expect(requests.at(-1)!.slice(-2)).toEqual([image(1), image(2)]);
    expect(requests.at(-1)!.slice(0, -2)).toEqual(requests.at(-2));
  }, 30_000);
});
