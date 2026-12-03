// Run capture stores each model request's change since the previous request
// and gives every read the whole context back (version 1's shape).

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
import type { CaseKey } from "../src/env.ts";

const runtime = (exports as unknown as { default: unknown }).default as {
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
