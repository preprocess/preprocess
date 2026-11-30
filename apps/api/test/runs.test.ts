// Observability's runs (PRE-186): the runs index the case writer keeps, who
// may read runs, health and traces, how a run's trace is cut from the case's
// capture, and another organization reaching none of it.

import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { agents } from "@preprocess/db/schema/access";
import { caseRuns, cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { recordCaseEvent } from "../src/cases.ts";
import type { Env, RunCapture, Runtime } from "../src/env.ts";
import { traceIdOf } from "../src/otel.ts";
import { addMember, createOrganization, signUp, testEnv } from "./helpers.ts";
import type { Client } from "./helpers.ts";

type Key = { organizationId: string; agentId: string; caseId: string };
const stored = new Map<string, RunCapture>();
const runtime = {
  readCapture: (k: Key) => Promise.resolve(stored.get(k.caseId) ?? null),
  getCase: (k: Key) =>
    Promise.resolve({ capture: stored.get(k.caseId)?.events ?? [] }),
  cancelCase: () => Promise.resolve(),
} as unknown as Runtime;
const environment: Env = testEnv({ RUNTIME: runtime });

type Run = {
  id: string;
  number: number;
  caseId: string;
  agentSlug: string;
  status: string;
  costMicroUsd: number;
  traceId: string;
};
type Step = {
  id: string;
  parentId: string | null;
  kind: string;
  name: string;
  status: string;
  durationMs: number | null;
  retry: number | null;
  tokensIn: number | null;
};

const seedAgent = async (org: string, userId: string, slug: string) => {
  const agentId = newId("agent");
  const deploymentId = newId("deployment");
  await withOrg(environment, orgId(org), async (tx) => {
    await tx.insert(agents).values({ id: agentId, organizationId: org, slug });
    await tx.insert(deployments).values({
      id: deploymentId,
      organizationId: org,
      agentId,
      environment: "production",
      status: "ready",
      bundleSha256: "00",
      sdkVersion: "0.1.0",
      manifest: {},
      source: "cli",
      createdBy: userId,
      promotedAt: new Date(),
    });
  });
  return { agentId, deploymentId };
};

const newCase = async (
  org: string,
  agent: { agentId: string; deploymentId: string },
  title: string,
) => {
  const id = newId("case");
  await withOrg(environment, orgId(org), (tx) =>
    tx.insert(cases).values({
      id,
      organizationId: org,
      agentId: agent.agentId,
      deploymentId: agent.deploymentId,
      status: "queued",
      source: "api",
      title,
    }),
  );
  return id;
};

const status = (
  org: string,
  agentId: string,
  caseId: string,
  s: "running" | "waiting" | "completed" | "failed" | "halted",
  costMicroUsd?: number,
) =>
  recordCaseEvent(environment, {
    type: "status",
    organizationId: org,
    agentId,
    caseId,
    status: s,
    waitingOn: null,
    reason: null,
    answers: null,
    error: s === "failed" ? { code: "run_failed", message: "boom" } : null,
    ...(costMicroUsd !== undefined && { costMicroUsd }),
  });

const at = (base: number, s: number) => new Date(base + s * 1000).toISOString();

describe("runs", () => {
  let org = "";
  let otherOrg = "";
  let owner: Client;
  let dev: Client;
  let operator: Client;
  let other: Client;
  let agent = { agentId: "", deploymentId: "" };
  let rerun = "";
  let failed = "";
  let otherCase = "";

  beforeAll(async () => {
    const ana = await signUp("Ana", environment);
    owner = ana.client;
    org = await createOrganization(owner, "Runs");
    dev = (await addMember(owner, org, "Dev")).client;
    const devId = (
      await dev.call<{ user: { id: string } }>("/api/auth/get-session")
    ).body.user.id;
    operator = (await addMember(owner, org, "Opal")).client;
    const groups = await owner.call<{ id: string; isDevelopers: boolean }[]>(
      "/v1/orgs/" + org + "/groups",
    );
    await owner.call(
      "/v1/orgs/" +
        org +
        "/groups/" +
        groups.body.find((g) => g.isDevelopers)!.id +
        "/members/" +
        devId,
      { method: "PUT" },
    );
    const bob = await signUp("Bob", environment);
    other = bob.client;
    otherOrg = await createOrganization(other, "Elsewhere");

    agent = await seedAgent(org, ana.userId, "invoices");
    rerun = await newCase(org, agent, "Northwind renewal");
    await status(org, agent.agentId, rerun, "running");
    await status(org, agent.agentId, rerun, "waiting", 120_000);
    await status(org, agent.agentId, rerun, "running");
    await status(org, agent.agentId, rerun, "completed", 200_000);
    failed = await newCase(org, agent, "INV-20931 Contoso");
    await status(org, agent.agentId, failed, "running");
    await status(org, agent.agentId, failed, "failed", 50_000);

    const elsewhere = await seedAgent(otherOrg, bob.userId, "secret-agent");
    otherCase = await newCase(otherOrg, elsewhere, "Not yours");
    await status(otherOrg, elsewhere.agentId, otherCase, "running");
  });

  it("keeps one row per run, costed from the case's cost", async () => {
    const rows = await withOrg(environment, orgId(org), (tx) =>
      tx
        .select()
        .from(caseRuns)
        .where(eq(caseRuns.caseId, rerun))
        .orderBy(caseRuns.number),
    );
    expect(rows.map((r) => [r.number, r.status, r.costMicroUsd])).toEqual([
      [1, "waiting", 120_000],
      [2, "completed", 80_000],
    ]);
    expect(rows.every((r) => r.endedAt !== null)).toBe(true);
    expect(rows[0]!.traceId).toBe(await traceIdOf(rerun));
  });

  it("lists runs newest first for Owners and Developers", async () => {
    for (const client of [owner, dev]) {
      const page = await client.call<{ items: Run[] }>(
        "/v1/orgs/" + org + "/runs",
      );
      expect(page.status).toBe(200);
      expect(page.body.items.map((r) => [r.caseId, r.number])).toEqual([
        [failed, 1],
        [rerun, 2],
        [rerun, 1],
      ]);
      expect(page.body.items[0]!.agentSlug).toBe("invoices");
    }
  });

  it("filters by status, agent, search and trace id, and pages", async () => {
    const base = "/v1/orgs/" + org + "/runs";
    const failing = await owner.call<{ items: Run[] }>(
      base + "?status=failed,halted",
    );
    expect(failing.body.items.map((r) => r.caseId)).toEqual([failed]);
    const byTitle = await owner.call<{ items: Run[] }>(
      base + "?search=northwind",
    );
    expect(byTitle.body.items).toHaveLength(2);
    const trace = await traceIdOf(failed);
    const byTrace = await owner.call<{ items: Run[] }>(
      base + "?search=" + trace.slice(0, 8),
    );
    expect(byTrace.body.items.map((r) => r.caseId)).toEqual([failed]);
    const noAgent = await owner.call<{ items: Run[] }>(base + "?agent=nobody");
    expect(noAgent.body.items).toEqual([]);
    const first = await owner.call<{ items: Run[]; cursor: string }>(
      base + "?limit=2",
    );
    expect(first.body.items).toHaveLength(2);
    const second = await owner.call<{ items: Run[]; cursor: string | null }>(
      base + "?limit=2&cursor=" + encodeURIComponent(first.body.cursor),
    );
    expect(second.body.items.map((r) => [r.caseId, r.number])).toEqual([
      [rerun, 1],
    ]);
    expect(second.body.cursor).toBeNull();
  });

  it("sums health over the filter", async () => {
    const health = await owner.call<{
      runs: number;
      failed: number;
      medianMs: number | null;
      costMicroUsd: number;
    }>("/v1/orgs/" + org + "/runs/health?agent=invoices");
    expect(health.status).toBe(200);
    expect(health.body.runs).toBe(3);
    expect(health.body.failed).toBe(1);
    expect(health.body.costMicroUsd).toBe(250_000);
    expect(health.body.medianMs).not.toBeNull();
  });

  it("refuses operators and other organizations", async () => {
    for (const path of ["/runs", "/runs/health", "/cases/" + rerun + "/runs"])
      expect((await operator.call("/v1/orgs/" + org + path)).status, path).toBe(
        403,
      );
    expect((await other.call("/v1/orgs/" + org + "/runs")).status).toBe(403);
    // Another organization's runs are not in your list, by id or by search.
    const mine = await owner.call<{ items: Run[] }>(
      "/v1/orgs/" + org + "/runs?search=Not",
    );
    expect(mine.body.items).toEqual([]);
    const [theirs] = await withOrg(environment, orgId(otherOrg), (tx) =>
      tx
        .select({ id: caseRuns.id })
        .from(caseRuns)
        .where(eq(caseRuns.caseId, otherCase)),
    );
    expect(
      (await owner.call("/v1/orgs/" + org + "/runs/" + theirs!.id)).status,
    ).toBe(404);
    expect(
      (await owner.call("/v1/orgs/" + org + "/cases/" + otherCase + "/runs"))
        .status,
    ).toBe(404);
    const health = await other.call<{ runs: number }>(
      "/v1/orgs/" + otherOrg + "/runs/health",
    );
    expect(health.body.runs).toBe(1);
  });

  it("cuts a run's trace from the case's capture and nests its steps", async () => {
    const [run1, run2] = await withOrg(environment, orgId(org), (tx) =>
      tx
        .select()
        .from(caseRuns)
        .where(eq(caseRuns.caseId, rerun))
        .orderBy(caseRuns.number),
    );
    const t = run2!.startedAt.getTime();
    const marker = (s: number) => ({
      seq: 0,
      at: at(t, s),
      kind: "case.event" as const,
      data: { type: "status", status: "running" },
    });
    const events: RunCapture["events"] = [
      { seq: 1, at: at(t, -60), kind: "case.started", data: {} },
      marker(-60),
      {
        seq: 2,
        at: at(t, -59),
        kind: "model.request",
        data: { turn: 1, model: "old-run" },
      },
      marker(0),
      {
        seq: 3,
        at: at(t, 1),
        kind: "model.request",
        data: {
          turn: 2,
          model: "kimi-k3.1-pro",
          context: { messages: [{ role: "user", content: "hi" }] },
        },
      },
      {
        seq: 4,
        at: at(t, 5),
        kind: "model.response",
        data: {
          turn: 2,
          ms: 4000,
          stopReason: "toolUse",
          usage: { input: 8214, output: 412, cost: { total: 0.03 } },
          message: {
            content: [{ type: "toolCall", id: "c1", name: "crm.lookup" }],
          },
        },
      },
      {
        seq: 5,
        at: at(t, 5),
        kind: "tool.call",
        data: {
          callId: "c1",
          name: "crm.lookup",
          input: { domain: "northwind.example" },
        },
      },
      {
        seq: 6,
        at: at(t, 6),
        kind: "mcp.call",
        data: { server: "docusign", error: true },
      },
      {
        seq: 7,
        at: at(t, 35),
        kind: "tool.result",
        data: {
          callId: "c1",
          name: "crm.lookup",
          ms: 30000,
          isError: true,
          output: "Timed out",
        },
      },
      {
        seq: 8,
        at: at(t, 37),
        kind: "tool.result",
        data: {
          callId: "c1",
          name: "crm.lookup",
          ms: 1400,
          attempt: 1,
          isError: false,
          output: "{}",
        },
      },
      {
        seq: 9,
        at: at(t, 38),
        kind: "schema.answer",
        data: { results: [{ path: "vendor", result: "ok" }] },
      },
    ];
    stored.set(rerun, {
      format: "preprocess.run",
      version: 1,
      organizationId: org,
      agentId: agent.agentId,
      deploymentId: agent.deploymentId,
      caseId: rerun,
      sdkVersion: "0.1.0",
      model: "kimi-k3.1-pro",
      status: "completed",
      usage: {
        input: 0,
        output: 0,
        costMicroUsd: 0,
        charges: { model: 0, decide: 0, ocr: 0 },
      },
      events,
    });
    const trace = await dev.call<{
      run: Run & { runs: number };
      steps: Step[];
    }>("/v1/orgs/" + org + "/runs/" + run2!.id);
    expect(trace.status).toBe(200);
    expect(trace.body.run.runs).toBe(2);
    const steps = trace.body.steps;
    expect(steps.map((s) => [s.kind, s.name, s.status, s.retry])).toEqual([
      ["run", "Run 2", "passed", null],
      ["model", "kimi-k3.1-pro", "passed", null],
      ["tool", "crm.lookup", "failed", null],
      ["mcp", "docusign", "failed", null],
      ["tool", "crm.lookup", "passed", 1],
      ["answer", "vendor", "passed", null],
    ]);
    const [, model, tool, mcp, retry] = steps;
    expect(model!.tokensIn).toBe(8214);
    expect(tool!.parentId).toBe(model!.id);
    expect(mcp!.parentId).toBe(tool!.id);
    expect(retry!.parentId).toBe(model!.id);

    const first = await owner.call<{ steps: Step[] }>(
      "/v1/orgs/" + org + "/runs/" + run1!.id,
    );
    expect(first.body.steps.map((s) => s.name)).toEqual(["Run 1", "old-run"]);

    // Retention deleted the capture after the run ended.
    await withOrg(environment, orgId(org), (tx) =>
      tx
        .update(cases)
        .set({ capturePurgedAt: new Date(Date.now() + 1000) })
        .where(eq(cases.id, rerun)),
    );
    const purged = await owner.call<{
      steps: Step[] | null;
      purgedAt: string | null;
    }>("/v1/orgs/" + org + "/runs/" + run2!.id);
    expect(purged.body.steps).toBeNull();
    expect(purged.body.purgedAt).not.toBeNull();
    expect(
      (await operator.call("/v1/orgs/" + org + "/runs/" + run2!.id)).status,
    ).toBe(403);
  });

  it("lists a case's runs for the case room", async () => {
    const runs = await dev.call<{ items: { number: number }[] }>(
      "/v1/orgs/" + org + "/cases/" + rerun + "/runs",
    );
    expect(runs.body.items.map((r) => r.number)).toEqual([1, 2]);
  });

  it("ends the latest run when a person cancels the case", async () => {
    const id = await newCase(org, agent, "Woodgrove NDA");
    await status(org, agent.agentId, id, "running");
    await status(org, agent.agentId, id, "waiting", 10_000);
    const cancel = await dev.call(
      "/v1/orgs/" + org + "/cases/" + id + "/cancel",
      {
        body: {},
      },
    );
    expect(cancel.status).toBe(204);
    const rows = await withOrg(environment, orgId(org), (tx) =>
      tx.select().from(caseRuns).where(eq(caseRuns.caseId, id)),
    );
    expect(rows.map((r) => [r.number, r.status])).toEqual([[1, "cancelled"]]);
    expect(rows[0]!.endedAt).not.toBeNull();
  });
});
