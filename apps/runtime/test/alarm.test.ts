import { evictDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import type { CaseView } from "../src/case-runtime.ts";
import type { CaseKey, StartCase } from "../src/env.ts";
import { deploy } from "./deploy.ts";
// Bundled by vitest.config.ts, as the deploy command uploads it.
import failingAgent from "./dist/failing-agent.js?raw";

const runtime = (exports as unknown as { default: unknown }).default as {
  startCase(start: StartCase): Promise<CaseView>;
  getCase(c: CaseKey): Promise<CaseView>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the object's alarm", () => {
  it("resumes a model retry's backoff after the object is evicted mid-backoff", async () => {
    const key = {
      organizationId: "org_wake",
      agentId: "agt_failing",
      caseId: "case_1",
    };
    const { bundleHash } = await deploy(
      { ...key, deploymentId: "dep_1" },
      failingAgent,
    );
    await runtime.startCase({
      ...key,
      deploymentId: "dep_1",
      bundleHash,
      network: { allow: [], block: [] },
      input: {
        text: "Check stock for SKU A1 and its carrier status. [fail-once org_wake]",
      },
      settings: {
        model: "deepseek-v4.1-flash",
        reasoning: "low",
        ocr: false,
        timeoutSeconds: null,
        toolRetries: null,
        evals: { onPush: false },
        schedules: {},
      },
    });
    // The first model call gets a 503, and pi waits about 2 s before it
    // retries. Evict the object inside that wait and leave it alone, so only
    // its alarm can bring the run back.
    await sleep(500);
    const stub = (
      env as unknown as { CASE_RUNTIME: DurableObjectNamespace }
    ).CASE_RUNTIME.getByName(
      `${key.organizationId}:${key.agentId}:${key.caseId}`,
    );
    await evictDurableObject(stub);
    await sleep(8_000);
    const view = await runtime.getCase(key);
    expect(
      view.capture.some(
        (e) =>
          e.kind === "tool.result" &&
          (e.data as { name: string }).name === "lookup_stock",
      ),
    ).toBe(true);
  });
});
