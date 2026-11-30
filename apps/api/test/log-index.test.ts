// The run log index: what the queue consumer writes, that a query reads it
// only once the organization's coverage holds its whole window, that it pages
// like the log store, that large data is fetched whole on request, and that
// one organization never reads or writes another's rows.

import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { agents } from "@preprocess/db/schema/access";
import { cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { runLogCoverage, runLogIndex } from "@preprocess/db/schema/logs";
import { logId, type LogRecord } from "@preprocess/logs";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  backfillIndex,
  DATA_CAP,
  INDEX_DAYS,
  queryIndex,
  trimIndex,
} from "../src/log-index.ts";
import { ingestLogs, logStore } from "../src/logs.ts";
import type { Client } from "./helpers.ts";
import { createOrganization, signUp, testEnv } from "./helpers.ts";

const environment = testEnv();
const DAY = 86_400_000;

type Page = {
  logs: Array<{
    id: string;
    kind: string;
    dataTruncated?: boolean;
    data: Record<string, unknown>;
  }>;
  cursor: string | null;
};

const seed = async (client: Client, name: string) => {
  const org = await createOrganization(client, name);
  const agentId = newId("agent");
  const deploymentId = newId("deployment");
  const caseId = newId("case");
  await withOrg(environment, orgId(org), async (tx) => {
    await tx
      .insert(agents)
      .values({ id: agentId, organizationId: org, slug: "invoices" });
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
      createdBy: "seed",
      promotedAt: new Date(),
    });
    await tx.insert(cases).values({
      id: caseId,
      organizationId: org,
      agentId,
      deploymentId,
      status: "completed",
      source: "api",
    });
  });
  return { org, agentId, deploymentId, caseId };
};

type Scope = Awaited<ReturnType<typeof seed>>;

const record = (
  scope: Scope,
  at: number,
  fields: Partial<LogRecord> = {},
): LogRecord => ({
  id: logId(at),
  at: new Date(at).toISOString(),
  organizationId: scope.org,
  agentId: scope.agentId,
  deploymentId: scope.deploymentId,
  caseId: scope.caseId,
  source: "platform",
  level: "info",
  kind: "model.call",
  message: "Model call",
  durationMs: 12,
  traceId: null,
  spanId: null,
  error: null,
  data: "{}",
  ...fields,
});

const covered = async (org: string) =>
  withOrg(environment, orgId(org), async (tx) => {
    const [row] = await tx
      .select()
      .from(runLogCoverage)
      .where(eq(runLogCoverage.organizationId, org));
    return row?.since ?? null;
  });

const cover = async (...orgs: string[]) => {
  for (let i = 0; i < 100; i++) {
    const done = await Promise.all(orgs.map(covered));
    if (done.every(Boolean)) return;
    await backfillIndex(environment);
  }
  throw new Error("backfill never covered " + orgs.join(", "));
};

let owner: Client;
let other: Client;
let a: Scope;
let b: Scope;
let big: LogRecord;
let beforeIndex: LogRecord[];

beforeAll(async () => {
  owner = (await signUp("Ida", environment)).client;
  a = await seed(owner, "Acme Index");
  other = (await signUp("Ned", environment)).client;
  b = await seed(other, "Globex Index");
  const now = Date.now();
  // Written to the log store before the index existed: the backfill's part.
  beforeIndex = [1, 2, 3].map((i) =>
    record(a, now - 60_000 * (10 - i), { kind: "case.started" + i }),
  );
  await logStore(environment).write(beforeIndex);
  big = record(a, now - 5000, {
    kind: "tool.call",
    data: JSON.stringify({ blob: "x".repeat(DATA_CAP + 100) }),
  });
  await ingestLogs(environment, [
    big,
    ...[1, 2, 3, 4].map((i) => record(a, now - 4000 + i * 100)),
    record(b, now - 3000, { message: "Globex secret" }),
  ]);
});

describe("the run log index", () => {
  it("indexes the consumer's agent records but serves nothing before coverage", async () => {
    const rows = await withOrg(environment, orgId(a.org), (tx) =>
      tx.select().from(runLogIndex),
    );
    expect(rows).toHaveLength(5);
    expect(rows.find((r) => r.id === big.id)).toMatchObject({
      data: null,
      dataTruncated: true,
    });
    expect(
      await queryIndex(environment, {
        organizationId: a.org,
        agents: true,
        limit: 100,
      }),
    ).toBeNull();
    const res = await owner.call<Page>(
      "/v1/orgs/" + a.org + "/logs?agents=true",
    );
    expect(res.body.logs.map((l) => l.id)).toEqual(
      expect.arrayContaining(beforeIndex.map((r) => r.id)),
    );
  });

  it("serves the same pages as the log store once backfilled", async () => {
    const pages = async () => {
      const first = await owner.call<Page>(
        "/v1/orgs/" + a.org + "/logs?agents=true&limit=4",
      );
      const next = await owner.call<Page>(
        "/v1/orgs/" +
          a.org +
          "/logs?agents=true&limit=4&cursor=" +
          first.body.cursor,
      );
      return [first.body, next.body].map((p) => ({
        ids: p.logs.map((l) => l.id),
        cursor: p.cursor,
      }));
    };
    const fromStore = await pages();
    await cover(a.org, b.org);
    expect(await covered(a.org)).not.toBeNull();
    const indexed = await queryIndex(environment, {
      organizationId: a.org,
      agents: true,
      limit: 100,
    });
    expect(indexed?.records).toHaveLength(8);
    expect(await pages()).toEqual(fromStore);
  });

  it("falls back to the log store for windows and queries it can't answer whole", async () => {
    const q = { organizationId: a.org, agents: true, limit: 100 };
    expect(await queryIndex(environment, { ...q, search: "Model" })).toBeNull();
    expect(
      await queryIndex(environment, { organizationId: a.org, limit: 100 }),
    ).toBeNull();
    expect(
      await queryIndex(environment, {
        ...q,
        from: new Date(Date.now() - (INDEX_DAYS + 1) * DAY).toISOString(),
      }),
    ).toBeNull();
  });

  it("lists large data as truncated and returns it whole on request", async () => {
    const res = await owner.call<Page>(
      "/v1/orgs/" + a.org + "/logs?agents=true",
    );
    const listed = res.body.logs.find((l) => l.id === big.id);
    expect(listed).toMatchObject({ dataTruncated: true, data: {} });
    const whole = await owner.call<{ data: { blob: string } }>(
      "/v1/orgs/" + a.org + "/logs/" + big.id,
    );
    expect(whole.status).toBe(200);
    expect(whole.body.data.blob).toHaveLength(DATA_CAP + 100);
  });

  it("never lets one organization read or write another's rows", async () => {
    const theirs = await withOrg(environment, orgId(a.org), (tx) =>
      tx
        .select()
        .from(runLogIndex)
        .where(eq(runLogIndex.organizationId, b.org)),
    );
    expect(theirs).toEqual([]);
    const all = await withOrg(environment, orgId(a.org), (tx) =>
      tx.select().from(runLogIndex),
    );
    expect(all.every((r) => r.organizationId === a.org)).toBe(true);
    await expect(
      withOrg(environment, orgId(a.org), (tx) =>
        tx.insert(runLogIndex).values({
          organizationId: b.org,
          id: logId(Date.now()),
          at: new Date(),
          agentId: b.agentId,
          source: "platform",
          level: "info",
          kind: "forged",
          message: "forged",
        }),
      ),
    ).rejects.toThrow();
    const bRows = await withOrg(environment, orgId(b.org), (tx) =>
      tx.select().from(runLogIndex),
    );
    const secret = bRows.find((r) => r.message === "Globex secret")!;
    expect(
      (await owner.call("/v1/orgs/" + a.org + "/logs/" + secret.id)).status,
    ).toBe(404);
    const listed = await owner.call<Page>(
      "/v1/orgs/" + a.org + "/logs?agents=true&case=" + b.caseId,
    );
    expect(listed.body.logs).toEqual([]);
  });

  it("drops rows past its days", async () => {
    const old = record(a, Date.now() - (INDEX_DAYS + 1) * DAY);
    await ingestLogs(environment, [old]);
    await trimIndex(environment);
    const rows = await withOrg(environment, orgId(a.org), (tx) =>
      tx.select().from(runLogIndex).where(eq(runLogIndex.id, old.id)),
    );
    expect(rows).toEqual([]);
  });
});
