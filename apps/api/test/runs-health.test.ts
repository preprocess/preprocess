// An agent's Observability strip (PRE-224): GET /runs/health with ?agent=
// computes the run count, failures, median and p95 duration and cost on the
// server, over that agent's runs in this organization only, for Owners,
// Admins and the Developers group.

import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { agents } from "@preprocess/db/schema/access";
import { caseRuns, cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { beforeAll, describe, expect, it } from "vitest";

import { addMember, createOrganization, signUp, testEnv } from "./helpers.ts";
import type { Client } from "./helpers.ts";

const environment = testEnv();

type Health = {
  runs: number;
  failed: number;
  medianMs: number | null;
  p95Ms: number | null;
  costMicroUsd: number;
};

type Fixture = {
  seconds: number | null;
  status: "running" | "completed" | "failed";
  costMicroUsd: number;
};

const base = Date.now() - 60 * 60 * 1000;

// An agent with a production deployment and one case per run, each run
// started a minute apart and ended after `seconds` (null: still running).
const seedRuns = async (
  org: string,
  userId: string,
  slug: string,
  runs: readonly Fixture[],
) => {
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
    for (const [i, run] of runs.entries()) {
      const caseId = newId("case");
      await tx.insert(cases).values({
        id: caseId,
        organizationId: org,
        agentId,
        deploymentId,
        status: run.status,
        source: "api",
        title: slug + " " + (i + 1),
      });
      const startedAt = new Date(base + i * 60_000);
      await tx.insert(caseRuns).values({
        id: newId("run"),
        organizationId: org,
        caseId,
        agentId,
        deploymentId,
        number: 1,
        traceId: caseId,
        status: run.status,
        startedAt,
        endedAt:
          run.seconds === null
            ? null
            : new Date(startedAt.getTime() + run.seconds * 1000),
        costMicroUsd: run.costMicroUsd,
      });
    }
  });
};

describe("runs health per agent", () => {
  let org = "";
  let otherOrg = "";
  let owner: Client;
  let admin: Client;
  let dev: Client;
  let operator: Client;
  let other: Client;

  beforeAll(async () => {
    const ana = await signUp("Ana", environment);
    owner = ana.client;
    org = await createOrganization(owner, "Strip");
    admin = (await addMember(owner, org, "Ada", "admin")).client;
    const developer = await addMember(owner, org, "Dev");
    dev = developer.client;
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
        developer.userId,
      { method: "PUT" },
    );

    // Ended runs of 1, 2, 3, 4 and 10 seconds, and one still running.
    await seedRuns(org, ana.userId, "invoices", [
      { seconds: 1, status: "completed", costMicroUsd: 10_000 },
      { seconds: 2, status: "completed", costMicroUsd: 20_000 },
      { seconds: 3, status: "failed", costMicroUsd: 30_000 },
      { seconds: 4, status: "completed", costMicroUsd: 40_000 },
      { seconds: 10, status: "failed", costMicroUsd: 50_000 },
      { seconds: null, status: "running", costMicroUsd: 0 },
    ]);
    // Another agent here, and an agent with the same slug elsewhere: neither
    // may move the strip.
    await seedRuns(org, ana.userId, "intake", [
      { seconds: 600, status: "failed", costMicroUsd: 9_000_000 },
    ]);
    const bob = await signUp("Bob", environment);
    other = bob.client;
    otherOrg = await createOrganization(other, "Elsewhere");
    await seedRuns(otherOrg, bob.userId, "invoices", [
      { seconds: 900, status: "failed", costMicroUsd: 7_000_000 },
      { seconds: 900, status: "failed", costMicroUsd: 7_000_000 },
    ]);
  });

  const health = (client: Client, organization: string, agent: string) =>
    client.call<Health>(
      "/v1/orgs/" + organization + "/runs/health?agent=" + agent,
    );

  it("computes the median and p95 of ended runs exactly", async () => {
    const strip = await health(owner, org, "invoices");
    expect(strip.status).toBe(200);
    // percentile_cont over 1, 2, 3, 4 and 10 s: the median is 3 s, and the
    // p95 sits 0.8 of the way from 4 s to 10 s.
    expect(strip.body).toEqual({
      runs: 6,
      failed: 2,
      medianMs: 3000,
      p95Ms: 8800,
      costMicroUsd: 150_000,
    });
  });

  it("counts only that agent's runs in this organization", async () => {
    expect((await health(owner, org, "intake")).body).toEqual({
      runs: 1,
      failed: 1,
      medianMs: 600_000,
      p95Ms: 600_000,
      costMicroUsd: 9_000_000,
    });
    expect((await health(other, otherOrg, "invoices")).body).toMatchObject({
      runs: 2,
      medianMs: 900_000,
    });
    expect((await health(owner, org, "nobody")).body).toEqual({
      runs: 0,
      failed: 0,
      medianMs: null,
      p95Ms: null,
      costMicroUsd: 0,
    });
  });

  it("serves Owners, Admins and Developers, and refuses everyone else", async () => {
    for (const client of [owner, admin, dev])
      expect((await health(client, org, "invoices")).body.medianMs).toBe(3000);
    expect((await health(operator, org, "invoices")).status).toBe(403);
    expect((await health(other, org, "invoices")).status).toBe(403);
    expect((await health(owner, otherOrg, "invoices")).status).toBe(403);
  });
});
