// A run capture that cannot be stored (PRE-250) must not leave a case
// running: it reports failed, with its charges, and its thread says why.

import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import type { CaseState, CaseView } from "../src/case-runtime.ts";
import type { CaseKey, StartCase } from "../src/env.ts";
import { deploy } from "./deploy.ts";
// Bundled by vitest.config.ts, as the deploy command uploads it.
import sampleAgent from "./dist/sample-agent.js?raw";
import turnLimitAgent from "./dist/turn-limit-agent.js?raw";

const runtime = (exports as unknown as { default: unknown }).default as {
  startCase(start: StartCase): Promise<CaseView>;
  getCase(c: CaseKey): Promise<CaseView>;
  caseState(c: CaseKey): Promise<CaseState>;
};

const NOT_STORED =
  "This run's record could not be stored, so its log is not available";

// Runs a case whose object cannot store its capture, as when the capture is
// too large to serialize.
const run = async (key: CaseKey, source: string) => {
  const { bundleHash } = await deploy(
    { ...key, deploymentId: "dep_1" },
    source,
    { ERP_TOKEN: "erp-test" },
  );
  await runInDurableObject(
    env.CASE_RUNTIME.getByName(
      `${key.organizationId}:${key.agentId}:${key.caseId}`,
    ),
    (instance) => {
      const object = instance as unknown as { env: typeof env };
      object.env = Object.create(object.env, {
        RUNS: {
          value: {
            put: () => Promise.reject(new RangeError("Invalid string length")),
          },
        },
      }) as typeof env;
    },
  );
  await runtime.startCase({
    ...key,
    deploymentId: "dep_1",
    bundleHash,
    network: { allow: [], block: [] },
    input: { text: "Check stock for SKU A1 and its carrier status." },
  });
  for (let i = 0; i < 200; i++) {
    const view = await runtime.getCase(key);
    if (view.status !== "running") return view;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("case did not settle");
};

const reported = (view: CaseView) =>
  view.capture
    .filter((e) => e.kind === "case.event" && e.data.type === "status")
    .map((e) => e.data)
    .at(-1);

describe("a run capture that cannot be stored", () => {
  it("fails a case that would have completed, and reports its charges", async () => {
    const key = {
      organizationId: "org_seal",
      agentId: "agt_seal",
      caseId: "case_done",
    };
    const view = await run(key, sampleAgent);
    expect(view.status).toBe("failed");
    expect(view.reason).toBe("capture_failed");
    expect(reported(view)).toMatchObject({
      status: "failed",
      error: { code: "run_failed", message: NOT_STORED },
    });
    expect(reported(view)!.costMicroUsd).toBeGreaterThan(0);
    expect(reported(view)!.captureBytes).toBeUndefined();
    const state = await runtime.caseState(key);
    expect(state.thread.map((m) => m.text)).toContain(NOT_STORED);
    expect(await env.RUNS.head(view.captureKey)).toBeNull();
  });

  it("keeps a failed run's reason and says both in the thread", async () => {
    const key = {
      organizationId: "org_seal",
      agentId: "agt_seal_turns",
      caseId: "case_failed",
    };
    const view = await run(key, turnLimitAgent);
    expect(view.status).toBe("failed");
    expect(view.reason).toBe("turn_limit");
    expect(reported(view)).toMatchObject({
      status: "failed",
      error: { code: "run_failed", message: "Stopped: turn limit (1) reached" },
    });
    expect(reported(view)!.costMicroUsd).toBeGreaterThan(0);
    const state = await runtime.caseState(key);
    expect(state.thread.map((m) => m.text)).toEqual(
      expect.arrayContaining(["Stopped: turn limit (1) reached", NOT_STORED]),
    );
  });
});
