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
import { orgSync } from "../src/sync/org-sync.ts";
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

describe("seeds scoped to the page", () => {
  let fx: Fixture;
  let first: Awaited<ReturnType<typeof newCase>>;

  beforeAll(async () => {
    fx = await createFixture("Scopeco");
    first = await newCase(fx, "alpha", "Before the seed");
    await mention(first, "@ops before the seed");
  });

  const entitiesOf = (frames: readonly ServerMessage[]) =>
    new Set(
      frames.flatMap((m) =>
        m.t === "rows" ? m.rows.map((r) => r.entity) : [],
      ),
    );

  it("seeds only what the page shows; the socket sends the rest after it", async () => {
    const frames = (await seed(fx.member, fx.org, "agent"))!;
    expect(entitiesOf(frames)).toEqual(new Set(["agent"]));
    expect(frames.at(-1)).toMatchObject({ t: "ready", entities: ["agent"] });
    expect(entitiesOf((await seed(fx.member, fx.org, "case"))!)).toEqual(
      new Set(["case"]),
    );
    const tab = new Tab(fx.member, fx.org, ALL);
    tab.sync.seed(frames);
    expect(tab.agents.has(fx.agents.alpha)).toBe(true);
    expect(tab.rows.size + tab.inbox.size).toBe(0);
    // A change after the seed's cursor: the catch-up carries it.
    const later = await newCase(fx, "alpha", "After the seed");
    await mention(later, "@ops after the seed");
    await tab.connect();
    expect(tab.sent.at(-1)).toMatchObject({
      t: "hello",
      epoch: frames[0]!.t === "reset" ? frames[0]!.epoch : null,
      missing: ["case", "inbox"],
    });
    expect(tab.frames.some((m) => m.t === "reset")).toBe(false);
    expect(tab.rows.has(first.caseId) && tab.rows.has(later.caseId)).toBe(true);
    const mentions = [...tab.inbox.values()].filter(
      (i) => i.kind === "mention",
    );
    expect(mentions.map((i) => i.case?.id).sort()).toEqual(
      [first.caseId, later.caseId].sort(),
    );
    expect(tab.agents.has(fx.agents.alpha)).toBe(true);
    // Resumed: a hello after it holds everything and names nothing missing.
    tab.disconnect();
    await tab.connect();
    expect(tab.sent.at(-1)).not.toHaveProperty("missing");
    expect(tab.frames.some((m) => m.t === "reset")).toBe(false);
    tab.disconnect();
  });

  it("answers a hello without `missing` as before: a full snapshot", async () => {
    const tab = new Tab(fx.member, fx.org, ALL);
    tab.outgoing = (message) => {
      if (message.t !== "hello") return message;
      const { missing: _, ...older } = message;
      return older;
    };
    tab.sync.seed((await seed(fx.member, fx.org, "agent"))!);
    await tab.connect();
    expect(tab.frames.filter((m) => m.t === "reset")).toHaveLength(1);
    expect(tab.rows.has(first.caseId)).toBe(true);
    expect(
      [...tab.inbox.values()].some((i) => i.case?.id === first.caseId),
    ).toBe(true);
    tab.disconnect();
  });

  it("works a current inbox out again only after a stamp", async () => {
    await mention(await newCase(fx, "alpha", "Quiet"), "@ops one");
    const derived = async () =>
      (await orgSync(testEnv(), fx.org).inspect()).inboxDerivations;
    const items = seededRows(await seed(fx.member, fx.org, "inbox"), "inbox");
    const unread = items.find((i) => i.entity === "inbox" && !i.data.read);
    expect(unread).toBeDefined();
    // Current: neither a seed nor a hello asks Postgres for the inbox.
    const before = await derived();
    await seed(fx.member, fx.org, "inbox");
    const tab = new Tab(fx.member, fx.org, ALL);
    await tab.connect();
    tab.disconnect();
    expect(await derived()).toBe(before);
    // Another person's read stamp leaves it current.
    await fx.owner.call(`/v1/orgs/${fx.org}/inbox/read`, {
      body: { keys: [unread!.id] },
    });
    await seed(fx.member, fx.org, "inbox");
    expect(await derived()).toBe(before);
    // The person's own read stamp makes it stale: worked out again, once.
    const response = await fx.member.call(`/v1/orgs/${fx.org}/inbox/read`, {
      body: { keys: [unread!.id] },
    });
    expect(response.status).toBe(204);
    const after = seededRows(await seed(fx.member, fx.org, "inbox"), "inbox");
    expect(after.find((i) => i.id === unread!.id)?.data).toMatchObject({
      read: true,
    });
    await seed(fx.member, fx.org, "inbox");
    expect(await derived()).toBe(before + 1);
  });
});

describe("the unread count on every seed", () => {
  let fx: Fixture;

  beforeAll(async () => {
    fx = await createFixture("Unreadco");
    await mention(await newCase(fx, "alpha", "One"), "@ops one");
    await mention(await newCase(fx, "alpha", "Two"), "@ops two");
    // On beta, which the Member may not see.
    await mention(await newCase(fx, "beta", "Hidden"), "@ops hidden");
  });

  const unreadOf = (frames: ServerMessage[] | null) => {
    const ready = frames?.at(-1);
    return ready?.t === "ready" ? ready.unread : null;
  };
  const derived = async () =>
    (await orgSync(testEnv(), fx.org).inspect()).inboxDerivations;

  it("names the person's own unread items, of agents they may see", async () => {
    // Working out the Member's inbox (the /inbox seed) makes it current.
    const items = seededRows(await seed(fx.member, fx.org, "inbox"), "inbox");
    const expected = items.filter(
      (i) => i.entity === "inbox" && !i.data.read,
    ).length;
    expect(expected).toBe(2);
    const before = await derived();
    const cases = await seed(fx.member, fx.org, "case");
    expect(seededRows(cases, "inbox")).toEqual([]);
    expect(unreadOf(cases)).toBe(expected);
    expect(unreadOf(await seed(fx.member, fx.org, "agent"))).toBe(expected);
    // Current: no seed asked Postgres for the inbox.
    expect(await derived()).toBe(before);
    // The Owner isn't in ops: their count is theirs (none), never the
    // Member's; another organization's Member gets only their own.
    await seed(fx.owner, fx.org, "inbox");
    expect(unreadOf(await seed(fx.owner, fx.org, "case"))).toBe(0);
    await seed(other.member, other.org, "inbox");
    const elsewhere = seededRows(
      await seed(other.member, other.org, "inbox"),
      "inbox",
    ).filter((i) => i.entity === "inbox" && !i.data.read).length;
    expect(unreadOf(await seed(other.member, other.org, "case"))).toBe(
      elsewhere,
    );
  });

  it("leaves the count out while the inbox is stale, without working it out", async () => {
    const items = seededRows(await seed(fx.member, fx.org, "inbox"), "inbox");
    const unread = items.find((i) => i.entity === "inbox" && !i.data.read);
    const response = await fx.member.call(`/v1/orgs/${fx.org}/inbox/read`, {
      body: { keys: [unread!.id] },
    });
    expect(response.status).toBe(204);
    const before = await derived();
    const cases = await seed(fx.member, fx.org, "case");
    expect(cases?.at(-1)).toMatchObject({ t: "ready" });
    expect(cases?.at(-1)).not.toHaveProperty("unread");
    expect(await derived()).toBe(before);
    // Worked out again (by a hello or the /inbox seed), the count is back.
    await seed(fx.member, fx.org, "inbox");
    expect(unreadOf(await seed(fx.member, fx.org, "case"))).toBe(1);
  });
});
