// A person's message reaches the agent at once, under their name: it joins a
// running run, or starts a closed case's next run.

import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import type { CaseState, CaseView } from "../src/case-runtime.ts";
import type { CaseKey, StartCase } from "../src/env.ts";
import { deploy } from "./deploy.ts";
// Bundled by vitest.config.ts, as the deploy command uploads it.
import sampleAgent from "./dist/sample-agent.js?raw";

const runtime = (exports as unknown as { default: unknown }).default as {
  startCase(start: StartCase): Promise<CaseView>;
  getCase(c: CaseKey): Promise<CaseView>;
  caseState(c: CaseKey): Promise<CaseState>;
  cancelCase(c: CaseKey): Promise<CaseState>;
  rerun(c: CaseKey): Promise<CaseState>;
  postMessage(
    c: CaseKey & { userId: string; name: string; text: string },
  ): Promise<{ id: string; mentioned: string[]; first: boolean }>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const settle = async (key: CaseKey) => {
  for (let i = 0; i < 200; i++) {
    const view = await runtime.getCase(key);
    if (view.status !== "running") return view;
    await sleep(50);
  }
  throw new Error("case did not settle");
};

// Every model request of the case, as the model got it.
const requests = (view: CaseView) =>
  view.capture
    .filter((e) => e.kind === "model.request")
    .map((e) => JSON.stringify(e.data));

const start = async (organizationId: string, text: string) => {
  const key = { organizationId, agentId: "agt_stock", caseId: "case_1" };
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
    input: { text },
  });
  return key;
};

describe("a person's message", () => {
  it("joins the running run, under the sender's name", async () => {
    // The first model call gets a 503 and pi waits about 2 s to retry, so
    // the run is still going when the message arrives.
    const key = await start(
      "org_msg_running",
      "Check stock for SKU A1 and its carrier status. [fail-once org_msg_running]",
    );
    await sleep(300);
    expect((await runtime.getCase(key)).status).toBe("running");
    await runtime.postMessage({
      ...key,
      userId: "usr_ana",
      name: "Ana Lima",
      text: "Also check SKU B2.",
    });
    const view = await settle(key);
    expect(view.status).toBe("completed");
    const state = await runtime.caseState(key);
    expect(state.run).toBe(1);
    expect(
      requests(view).some((r) =>
        r.includes(
          "Ana Lima wrote in the case thread:\\n\\nAlso check SKU B2.",
        ),
      ),
    ).toBe(true);
  });

  it("starts a completed case's next run, which completes", async () => {
    const key = await start(
      "org_msg_closed",
      "Check stock for SKU A1 and its carrier status.",
    );
    expect((await settle(key)).status).toBe("completed");
    const before = requests(await runtime.getCase(key)).length;
    await runtime.postMessage({
      ...key,
      userId: "usr_bo",
      name: "Bo Chen",
      text: "Is A1 still in stock?",
    });
    const view = await settle(key);
    expect(view.status).toBe("completed");
    const state = await runtime.caseState(key);
    expect(state.run).toBe(2);
    expect(state.thread.map((m) => m.text)).toContain("Run 2 started");
    expect(
      requests(view)
        .slice(before)
        .some((r) =>
          r.includes(
            "Bo Chen wrote in the case thread:\\n\\nIs A1 still in stock?",
          ),
        ),
    ).toBe(true);
  });

  it("is refused on a cancelled case", async () => {
    const key = await start(
      "org_msg_cancelled",
      "Check stock for SKU A1 and its carrier status. [fail-once org_msg_cancelled]",
    );
    await sleep(300);
    expect((await runtime.cancelCase(key)).status).toBe("cancelled");
    const refused = await runtime
      .postMessage({
        ...key,
        userId: "usr_ana",
        name: "Ana Lima",
        text: "Hello?",
      })
      .then(
        () => null,
        (error: unknown) => String(error),
      );
    expect(refused).toContain("case is cancelled");
    const state = await runtime.caseState(key);
    expect(state.status).toBe("cancelled");
    expect(state.thread.map((m) => m.text)).not.toContain("Hello?");
  });

  it("is repeated on rerun only when it never reached the agent", async () => {
    const key = await start(
      "org_msg_rerun",
      "Check stock for SKU A1 and its carrier status. [fail-once org_msg_rerun]",
    );
    await sleep(300);
    await runtime.postMessage({
      ...key,
      userId: "usr_ana",
      name: "Ana Lima",
      text: "Also check SKU B2.",
    });
    expect((await settle(key)).status).toBe("completed");
    // A message posted before messages reached the agent as they came: a
    // thread row with no transcript entry.
    const object = (
      env as unknown as { CASE_RUNTIME: DurableObjectNamespace }
    ).CASE_RUNTIME.getByName("org_msg_rerun:agt_stock:case_1");
    await runInDurableObject(object, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO thread (id, at, by, kind, text, grp, run) VALUES ('tm_old', ?, 'person:usr_bo', 'person', 'Is B2 back in stock?', NULL, 1)",
        new Date().toISOString(),
      );
    });
    const before = requests(await runtime.getCase(key)).length;
    await runtime.rerun(key);
    const view = await settle(key);
    expect(view.status).toBe("completed");
    const rerun = requests(view).slice(before);
    expect(
      rerun.some((r) =>
        r.includes("Messages in the thread:\\n- Is B2 back in stock?"),
      ),
    ).toBe(true);
    expect(rerun.some((r) => r.includes("- Also check SKU B2."))).toBe(false);
  });
});
