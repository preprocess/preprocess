// Run capture stores each model request's change since the previous request.
// The runtime hands those deltas over as stored; the API expands them.

import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import {
  CAPTURE_FORMAT,
  CAPTURE_VERSION,
  captureKey,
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
  rerun(c: CaseKey): Promise<unknown>;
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
describe("readCapture", () => {
  it("returns the capture as stored, each request a delta", async () => {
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
    expect(read).toEqual(stored);
  });
});

describe("a case's model requests", () => {
  it("store what changed since the previous request", async () => {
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

    expect(await runtime.readCapture(key)).toEqual(stored);
    expect(view.capture.filter((e) => e.kind === "model.request")).toEqual(
      stored.events.filter((e) => e.kind === "model.request"),
    );
  });

  it("carry on from the last request after the host restarts", async () => {
    const key = {
      organizationId: "org_delta",
      agentId: "agt_delta",
      caseId: "case_restart",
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
    const settled = async () => {
      let view = await runtime.getCase(key);
      for (let i = 0; i < 100 && view.status === "running"; i++) {
        await new Promise((r) => setTimeout(r, 50));
        view = await runtime.getCase(key);
      }
      expect(view.status).toBe("completed");
      return view.capture.filter((e) => e.kind === "model.request");
    };
    const before = await settled();
    const last = before.at(-1)!.data as {
      turn: number;
      delta: { from: number; messages: unknown[] };
    };

    const object = env.CASE_RUNTIME.getByName(
      "org_delta:agt_delta:case_restart",
    );
    await runInDurableObject(object, (_: CaseRuntime, state) =>
      state.abort("host restart"),
    ).catch(() => undefined);
    await runtime.rerun(key);

    const after = (await settled()).slice(before.length);
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]!.data.turn).toBe(last.turn + 1);
    expect((after[0]!.data.delta as { from: number }).from).toBe(
      last.delta.from + last.delta.messages.length,
    );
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
    const { from, last } = await runInDurableObject(
      object,
      (instance: CaseRuntime) => {
        const previous = instance
          .view()
          .capture.filter((e) => e.kind === "model.request")
          .at(-1)!.data.delta as { from: number; messages: unknown[] };
        const from = previous.from + previous.messages.length;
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
        return {
          from,
          last: instance
            .view()
            .capture.filter((e) => e.kind === "model.request")
            .at(-1)!,
        };
      },
    );
    expect(last.data.delta).toEqual({ from, messages: [image(1), image(2)] });
  }, 30_000);
});
