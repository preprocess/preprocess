// Live sync of agents and inboxes (design doc 11, stage C2): agent rows go
// to the connections that may see the agent, inbox items only to the person
// they belong to and only for agents they may see, never across
// organizations, and writes through the API and the platform reach open tabs
// without a manual poke.

import { createExecutionContext } from "cloudflare:test";
import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { agents, groupMembers } from "@preprocess/db/schema/access";
import { cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import type { ServerMessage, SyncEntity } from "@preprocess/sync/protocol";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import type { Env } from "../src/env.ts";
import { Platform } from "../src/platform.ts";
import type { Client } from "./helpers.ts";
import { testEnv } from "./helpers.ts";
import {
  createFixture,
  poke,
  Tab,
  waitFor,
  type Fixture,
} from "./sync-harness.ts";

const ALL: SyncEntity[] = ["case", "agent", "inbox"];

const environment: Env = testEnv({
  EMAILS: { send: () => Promise.resolve() } as unknown as Queue,
  WEBHOOKS: { send: () => Promise.resolve() } as unknown as Queue,
});
// The runtime's way in: case events through the platform entrypoint, which
// pokes the organization's sync object itself.
const platform = () => new Platform(createExecutionContext(), environment);

let f: Fixture;
let other: Fixture;

beforeAll(async () => {
  f = await createFixture("Inboxco");
  other = await createFixture("Otherco");
});

const newCase = async (fx: Fixture, agent: "alpha" | "beta", title: string) => {
  const id = newId("case");
  await withOrg(testEnv(), orgId(fx.org), (tx) =>
    tx.insert(cases).values({
      id,
      organizationId: fx.org,
      agentId: fx.agents[agent],
      deploymentId: fx.deployment[agent],
      status: "running",
      source: "api",
      title,
    }),
  );
  return { organizationId: fx.org, agentId: fx.agents[agent], caseId: id };
};

const waitOnOps = (key: Awaited<ReturnType<typeof newCase>>) =>
  platform().caseEvent({
    ...key,
    type: "status",
    status: "waiting",
    waitingOn: "ops",
    reason: null,
    answers: null,
    error: null,
  });

const mention = (key: Awaited<ReturnType<typeof newCase>>, message: string) =>
  platform().caseEvent({
    ...key,
    type: "mention",
    group: "ops",
    messageId: newId("case"),
    by: "agent",
    message,
  });

const seed = async (who: Client, org: string, need: string) =>
  (
    await who.call<{ frames: ServerMessage[] | null }>(
      `/v1/orgs/${org}/sync/seed?entities=${ALL.join(",")}&need=${need}`,
    )
  ).body.frames;

const seededRows = (frames: ServerMessage[] | null, entity: SyncEntity) =>
  (frames ?? []).flatMap((frame) =>
    frame.t === "rows" ? frame.rows.filter((r) => r.entity === entity) : [],
  );

describe("live sync of agents", () => {
  it("sends agent rows by access, never another organization's", async () => {
    const owner = new Tab(f.owner, f.org, ALL);
    const member = new Tab(f.member, f.org, ALL);
    const elsewhere = new Tab(other.owner, other.org, ALL);
    await owner.connect();
    await member.connect();
    await elsewhere.connect();
    expect([...owner.agents.keys()].sort()).toEqual(
      [f.agents.alpha, f.agents.beta].sort(),
    );
    // The Member's group has a grant on alpha only.
    expect([...member.agents.keys()]).toEqual([f.agents.alpha]);
    expect(JSON.stringify(member.frames)).not.toContain(f.agents.beta);
    expect([...elsewhere.agents.keys()].sort()).toEqual(
      [other.agents.alpha, other.agents.beta].sort(),
    );
    expect(JSON.stringify(elsewhere.frames)).not.toContain(f.agents.alpha);
    expect(member.agents.get(f.agents.alpha)).toMatchObject({
      slug: "alpha",
      archived: false,
      production: null,
    });
    for (const tab of [owner, member, elsewhere]) tab.disconnect();
  });

  it("keeps clients that don't ask for them on cases only", async () => {
    const tab = new Tab(f.owner, f.org);
    await tab.connect();
    expect(tab.agents.size).toBe(0);
    expect(tab.inbox.size).toBe(0);
    const entities = tab.frames.flatMap((frame) =>
      frame.t === "rows" ? frame.rows.map((r) => r.entity) : [],
    );
    expect(entities.every((e) => e === "case")).toBe(true);
    tab.disconnect();
  });

  it("follows the agent's writes: a new agent, a promotion, an archive", async () => {
    const owner = new Tab(f.owner, f.org, ALL);
    const member = new Tab(f.member, f.org, ALL);
    await owner.connect();
    await member.connect();
    const gamma = newId("agent");
    const deployment = newId("deployment");
    await withOrg(testEnv(), orgId(f.org), async (tx) => {
      await tx
        .insert(agents)
        .values({ id: gamma, organizationId: f.org, slug: "gamma" });
      await tx.insert(deployments).values({
        id: deployment,
        organizationId: f.org,
        agentId: gamma,
        environment: "production",
        status: "ready",
        bundleSha256: "00",
        sdkVersion: "0.1.0",
        manifest: { model: "m-large", reasoning: "high" },
        source: "cli",
        createdBy: f.ownerId,
        gitBranch: "main",
        gitCommit: "abc1234",
        promotedAt: new Date(),
      });
    });
    await poke(f);
    await waitFor(() => owner.agents.has(gamma), "new agent");
    expect(owner.agents.get(gamma)?.production).toMatchObject({
      id: deployment,
      status: "ready",
      model: "m-large",
      reasoning: "high",
      branch: "main",
      commit: "abc1234",
    });
    // Archiving through the API pokes the sync object after the write.
    const archived = await f.owner.call(
      `/v1/orgs/${f.org}/agents/gamma/archive`,
      { method: "POST" },
    );
    expect(archived.status).toBe(200);
    await waitFor(() => owner.agents.get(gamma)?.archived === true, "archive");
    // The Member has no grant on gamma: never a word of it.
    expect(member.agents.has(gamma)).toBe(false);
    expect(JSON.stringify(member.frames)).not.toContain(gamma);
    owner.disconnect();
    member.disconnect();
  });
});

describe("live sync of the inbox", () => {
  it("sends an item only to the person it belongs to", async () => {
    const owner = new Tab(f.owner, f.org, ALL);
    const member = new Tab(f.member, f.org, ALL);
    const elsewhere = new Tab(other.member, other.org, ALL);
    await owner.connect();
    await member.connect();
    await elsewhere.connect();
    const key = await newCase(f, "alpha", "Vendor check");
    await waitOnOps(key);
    await mention(key, "@ops please confirm the vendor");
    await waitFor(
      () =>
        [...member.inbox.values()].filter((i) => i.case?.id === key.caseId)
          .length === 2,
      "member items",
    );
    const items = [...member.inbox.values()].filter(
      (i) => i.case?.id === key.caseId,
    );
    expect(items.map((i) => i.kind).sort()).toEqual(["mention", "waiting"]);
    expect(items.every((i) => i.groupId === f.ops && !i.read)).toBe(true);
    // The Owner isn't in ops; another organization's Member is in its own ops.
    await waitFor(
      () => owner.rows.get(key.caseId)?.status === "waiting",
      "case",
    );
    expect(owner.inbox.size).toBe(0);
    expect(
      owner.frames.some((m) => JSON.stringify(m).includes('"inbox"')),
    ).toBe(false);
    expect(JSON.stringify(elsewhere.frames)).not.toContain(key.caseId);
    expect(elsewhere.inbox.size).toBe(0);
    // No emails, no people's names: ids and the case only.
    expect(JSON.stringify(items)).not.toMatch(/@[a-z0-9.-]+\.[a-z]+/i);
    // Seeds follow the same rule.
    const memberSeed = seededRows(
      await seed(f.member, f.org, "inbox"),
      "inbox",
    );
    expect(memberSeed.map((r) => r.id).sort()).toEqual(
      items.map((i) => i.id).sort(),
    );
    expect(seededRows(await seed(f.owner, f.org, "inbox"), "inbox")).toEqual(
      [],
    );
    expect(
      seededRows(await seed(other.member, other.org, "inbox"), "inbox"),
    ).toEqual([]);
    expect(
      (await f.member.call(`/v1/orgs/${other.org}/sync/seed`)).status,
    ).toBe(403);
    for (const tab of [owner, member, elsewhere]) tab.disconnect();
  });

  it("never sends an item on an agent the person can't see", async () => {
    const member = new Tab(f.member, f.org, ALL);
    await member.connect();
    // Waiting on the Member's group, but on beta, which ops has no grant on.
    const hidden = await newCase(f, "beta", "Not yours");
    await waitOnOps(hidden);
    await mention(hidden, "@ops not for you");
    const shown = await newCase(f, "alpha", "Yours");
    await waitOnOps(shown);
    await waitFor(
      () => [...member.inbox.values()].some((i) => i.case?.id === shown.caseId),
      "visible item",
    );
    expect(
      [...member.inbox.values()].some((i) => i.case?.id === hidden.caseId),
    ).toBe(false);
    expect(JSON.stringify(member.frames)).not.toContain(hidden.caseId);
    expect(
      seededRows(await seed(f.member, f.org, "inbox"), "inbox").some((r) =>
        JSON.stringify(r).includes(hidden.caseId),
      ),
    ).toBe(false);
    member.disconnect();
  });

  it("holds what the inbox route lists, of agents the person may see", async () => {
    const member = new Tab(f.member, f.org, ALL);
    await member.connect();
    const api = await f.member.call<{
      items: {
        key: string;
        read: boolean;
        case: { agent: { id: string } } | null;
      }[];
    }>(`/v1/orgs/${f.org}/inbox`);
    const expected = api.body.items
      .filter((i) => i.case?.agent.id === f.agents.alpha)
      .map((i) => [i.key, i.read]);
    expect(
      [...member.inbox.values()].map((i) => [i.id, i.read]).sort(),
    ).toEqual(expected.sort());
    member.disconnect();
  });

  it("marks read through the API, and the row follows", async () => {
    const member = new Tab(f.member, f.org, ALL);
    const second = new Tab(f.member, f.org, ALL);
    await member.connect();
    await second.connect();
    const unread = [...member.inbox.values()].find((i) => !i.read);
    expect(unread).toBeDefined();
    const response = await f.member.call(`/v1/orgs/${f.org}/inbox/read`, {
      body: { keys: [unread!.id] },
    });
    expect(response.status).toBe(204);
    await waitFor(
      () =>
        member.inbox.get(unread!.id)?.read === true &&
        second.inbox.get(unread!.id)?.read === true,
      "read in both tabs",
    );
    member.disconnect();
    second.disconnect();
  });

  it("catches up on items that arrived while away, without a snapshot", async () => {
    const member = new Tab(f.member, f.org, ALL);
    await member.connect();
    member.disconnect();
    const key = await newCase(f, "alpha", "While away");
    await mention(key, "@ops while you were out");
    await member.connect();
    expect(member.frames.filter((m) => m.t === "reset")).toHaveLength(1);
    expect(
      [...member.inbox.values()].some(
        (i) => i.kind === "mention" && i.case?.id === key.caseId,
      ),
    ).toBe(true);
    member.disconnect();
  });

  it("takes items away when the person leaves the group", async () => {
    const member = new Tab(f.member, f.org, ALL);
    await member.connect();
    expect(member.inbox.size).toBeGreaterThan(0);
    await withOrg(testEnv(), orgId(f.org), (tx) =>
      tx
        .delete(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, f.ops),
            eq(groupMembers.userId, f.memberId),
          ),
        ),
    );
    await poke(f);
    await waitFor(() => member.inbox.size === 0, "items gone");
    expect(member.agents.size).toBe(0);
    member.disconnect();
    // A tab that comes back after the change resyncs instead of resuming.
    const again = new Tab(f.member, f.org, ALL);
    await again.connect();
    expect(again.inbox.size).toBe(0);
    again.disconnect();
  });
});
