// Live sync (design doc 11): tenant isolation and role visibility on the
// pipe, delivery after commit with gap detection and resync, and revocation.

import { orgId, withOrg, withoutOrg } from "@preprocess/db/client";
import { member, session } from "@preprocess/db/schema/auth";
import { syncChanges } from "@preprocess/db/schema/sync";
import { and, asc, eq, inArray } from "drizzle-orm";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";

import type { ServerMessage } from "@preprocess/sync/protocol";

import { orgSync } from "../src/sync/org-sync.ts";
import { syncHealth } from "../src/sync/health.ts";
import { Client, signUp, testEnv } from "./helpers.ts";
import {
  alarm,
  createFixture,
  db,
  poke,
  Tab,
  truth,
  waitFor,
  type Fixture,
} from "./sync-harness.ts";

let f: Fixture;
let other: Fixture;

beforeAll(async () => {
  f = await createFixture("Syncco");
  other = await createFixture("Elsewhere");
  await db(f).addCases("alpha", 3, "Alpha");
  await db(f).addCases("beta", 2, "Beta");
  await db(other).addCases("alpha", 4, "Other");
});

describe("live sync", () => {
  it("sends each person only the cases they may see", async () => {
    const owner = new Tab(f.owner, f.org);
    const memberTab = new Tab(f.member, f.org);
    expect(await owner.connect()).toBe(101);
    expect(await memberTab.connect()).toBe(101);
    expect(owner.statuses()).toEqual(await truth(f, f.ownerId));
    expect(owner.rows.size).toBe(5);
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    expect(
      [...memberTab.rows.values()].every((c) => c.agentSlug === "alpha"),
    ).toBe(true);
    owner.disconnect();
    memberTab.disconnect();
  });

  it("runs parallel seeds together, and a write still waits for them", async () => {
    const stub = orgSync(testEnv(), f.org);
    const [owner, member] = await Promise.all([
      stub.seed(f.org, f.ownerId, ["case"], ["case"], true),
      stub.seed(f.org, f.memberId, ["case"], ["case"], true),
    ]);
    expect(owner?.[0]).toMatchObject({ t: "reset" });
    expect(member?.[0]).toMatchObject({ t: "reset" });
    const rows = (frames: ServerMessage[] | null) =>
      (frames ?? [])
        .flatMap((frame) => (frame.t === "rows" ? frame.rows : []))
        .filter((row) => row.entity === "case");
    expect(rows(owner).length).toBeGreaterThan(0);
    // The member sees fewer cases than the owner, so the shared turn didn't
    // hand them the owner's visibility.
    expect(rows(member).length).toBeLessThan(rows(owner).length);
    // A write after the reads still delivers, so the read lock released.
    await db(f).addCases("alpha", 1, "Parallel");
    await poke(f);
    const tab = new Tab(f.owner, f.org);
    await tab.connect();
    expect(tab.statuses()).toEqual(await truth(f, f.ownerId));
    tab.disconnect();
  });

  it("seeds a page with the frames a new socket gets, and resumes from them", async () => {
    const seed = async (who: Client, org: string) => {
      const response = await who.call<{ frames: ServerMessage[] | null }>(
        `/v1/orgs/${org}/sync/seed`,
      );
      return { status: response.status, frames: response.body.frames };
    };
    const owner = await seed(f.owner, f.org);
    expect(owner.status).toBe(200);
    const ownerTab = new Tab(f.owner, f.org);
    ownerTab.sync.seed(owner.frames!);
    expect(ownerTab.statuses()).toEqual(await truth(f, f.ownerId));
    const member = await seed(f.member, f.org);
    const memberTab = new Tab(f.member, f.org);
    memberTab.sync.seed(member.frames!);
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    // Seeded, the socket resumes: a catch-up, never a second snapshot.
    await db(f).addCases("alpha", 1, "Seeded");
    await poke(f);
    await memberTab.connect();
    expect(memberTab.frames.some((frame) => frame.t === "reset")).toBe(false);
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    memberTab.disconnect();
    // Never another organization's rows.
    expect((await seed(f.owner, other.org)).status).toBe(403);
  });

  it("never serves another organization or a signed-out caller", async () => {
    // A person of one organization can't open another's pipe.
    expect(await new Tab(f.owner, other.org).connect()).toBe(403);
    expect(await new Tab(new Client(testEnv()), f.org).connect()).toBe(401);
    const tab = new Tab(other.owner, other.org);
    await tab.connect();
    expect(tab.rows.size).toBe(4);
    const mine = await truth(f, f.ownerId);
    expect([...tab.rows.keys()].some((id) => mine.has(id))).toBe(false);
    tab.disconnect();
    // One organization's object refuses to serve another.
    const stub = orgSync(testEnv(), f.org);
    expect(await stub.poke(other.org)).toBe(false);
    const forged = await stub.fetch("https://sync/connect", {
      headers: {
        upgrade: "websocket",
        "x-sync-org": other.org,
        "x-sync-user": other.ownerId,
        "x-sync-session": "s",
        "x-sync-expires": String(Date.now() + 60_000),
      },
    });
    expect(forged.status).toBe(403);
  });

  it("delivers changes after commit, filtered per connection", async () => {
    const owner = new Tab(f.owner, f.org);
    const memberTab = new Tab(f.member, f.org);
    await owner.connect();
    await memberTab.connect();
    const [beta] = await db(f).addCases("beta", 1, "New beta");
    const [alpha] = await db(f).addCases("alpha", 1, "New alpha");
    await poke(f);
    await waitFor(
      () => owner.rows.has(alpha!) && owner.rows.has(beta!),
      "owner rows",
    );
    await waitFor(() => memberTab.rows.has(alpha!), "member row");
    expect(memberTab.rows.has(beta!)).toBe(false);
    expect(
      memberTab.frames.some((m) => JSON.stringify(m).includes(beta!)),
    ).toBe(false);
    await db(f).setStatus([alpha!], "completed");
    await poke(f);
    await waitFor(
      () => memberTab.rows.get(alpha!)?.status === "completed",
      "status",
    );
    await db(f).remove([alpha!]);
    await poke(f);
    await waitFor(() => !memberTab.rows.has(alpha!), "delete");
    expect(owner.statuses()).toEqual(await truth(f, f.ownerId));
    owner.disconnect();
    memberTab.disconnect();
  });

  it("catches a change whose poke was lost at the next alarm", async () => {
    const owner = new Tab(f.owner, f.org);
    await owner.connect();
    const [id] = await db(f).addCases("alpha", 1, "Unpoked");
    await new Promise((r) => setTimeout(r, 50));
    expect(owner.rows.has(id!)).toBe(false);
    await alarm(f);
    await waitFor(() => owner.rows.has(id!), "alarm delivery");
    owner.disconnect();
  });

  it("detects a lost frame and resyncs from its cursor", async () => {
    const owner = new Tab(f.owner, f.org);
    await owner.connect();
    let dropped = 0;
    owner.drop = (m) => m.t === "changes" && dropped++ === 0;
    const [a] = await db(f).addCases("beta", 1, "Lost");
    await poke(f);
    await waitFor(() => dropped === 1, "drop");
    expect(owner.rows.has(a!)).toBe(false);
    const [b] = await db(f).addCases("beta", 1, "After");
    await poke(f);
    await waitFor(() => owner.rows.has(a!) && owner.rows.has(b!), "resync");
    expect(owner.sync.state.gaps).toBe(1);
    // The resync was a catch-up, not a snapshot.
    expect(owner.frames.filter((m) => m.t === "reset")).toHaveLength(1);
    expect(owner.statuses()).toEqual(await truth(f, f.ownerId));
    owner.disconnect();
  });

  it("resumes after a reconnect without a snapshot", async () => {
    const tab = new Tab(f.owner, f.org);
    await tab.connect();
    tab.disconnect();
    const [id] = await db(f).addCases("alpha", 1, "While away");
    await db(f).setStatus([[...tab.rows.keys()][0]!], "failed");
    await tab.connect();
    expect(tab.frames.filter((m) => m.t === "reset")).toHaveLength(1);
    expect(tab.rows.has(id!)).toBe(true);
    expect(tab.statuses()).toEqual(await truth(f, f.ownerId));
    tab.disconnect();
  });

  it("revokes: a Member who loses a grant stops seeing its cases", async () => {
    const memberTab = new Tab(f.member, f.org);
    await memberTab.connect();
    await db(f).grant("beta");
    const granted = Date.now();
    await poke(f);
    await waitFor(
      () => [...memberTab.rows.values()].some((c) => c.agentSlug === "beta"),
      "grant",
    );
    const grantMs = Date.now() - granted;
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    await db(f).revoke("beta");
    const revoked = Date.now();
    await poke(f);
    await waitFor(
      () => ![...memberTab.rows.values()].some((c) => c.agentSlug === "beta"),
      "revoke",
    );
    const revokeMs = Date.now() - revoked;
    console.log(JSON.stringify({ sync: "revocation", grantMs, revokeMs }));
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    // A change to a revoked agent's case never reaches the Member.
    const before = memberTab.frames.length;
    const [hidden] = await db(f).addCases("beta", 1, "Hidden");
    await poke(f);
    await new Promise((r) => setTimeout(r, 50));
    expect(
      memberTab.frames
        .slice(before)
        .some((m) => JSON.stringify(m).includes(hidden!)),
    ).toBe(false);
    memberTab.disconnect();
  });

  it("revokes without a poke, by the alarm, and on a reconnect", async () => {
    const memberTab = new Tab(f.member, f.org);
    await memberTab.connect();
    await db(f).grant("beta");
    await alarm(f);
    await waitFor(
      () => [...memberTab.rows.values()].some((c) => c.agentSlug === "beta"),
      "grant by alarm",
    );
    memberTab.disconnect();
    await db(f).revoke("beta");
    // The visibility the client's rows were sent under no longer holds, so
    // the reconnect is a fresh snapshot.
    await memberTab.connect();
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    expect(memberTab.frames.filter((m) => m.t === "reset")).toHaveLength(2);
    memberTab.disconnect();
  });

  it("follows role changes and removal from the organization", async () => {
    const memberTab = new Tab(f.member, f.org);
    await memberTab.connect();
    const setRole = (role: string) =>
      withoutOrg(testEnv(), "test", (tx) =>
        tx
          .update(member)
          .set({ role })
          .where(
            and(
              eq(member.organizationId, f.org),
              eq(member.userId, f.memberId),
            ),
          ),
      );
    await setRole("admin");
    await poke(f);
    const all = (await truth(f, f.ownerId)).size;
    await waitFor(() => memberTab.rows.size === all, "admin sees all");
    expect(memberTab.statuses()).toEqual(await truth(f, f.ownerId));
    await setRole("member");
    await poke(f);
    await waitFor(
      () => ![...memberTab.rows.values()].some((c) => c.agentSlug === "beta"),
      "demoted",
    );
    expect(memberTab.statuses()).toEqual(await truth(f, f.memberId));
    await withoutOrg(testEnv(), "test", (tx) =>
      tx
        .delete(member)
        .where(
          and(eq(member.organizationId, f.org), eq(member.userId, f.memberId)),
        ),
    );
    await poke(f);
    await waitFor(() => memberTab.closed !== null, "removed");
    expect(memberTab.closed?.code).toBe(4401);
  });

  it("closes a tab whose session ended", async () => {
    const extra = await signUp("Sid");
    await withoutOrg(testEnv(), "test", (tx) =>
      tx.insert(member).values({
        id: crypto.randomUUID(),
        organizationId: f.org,
        userId: extra.userId,
        role: "admin",
        createdAt: new Date(),
      }),
    );
    const tab = new Tab(extra.client, f.org);
    expect(await tab.connect()).toBe(101);
    await withoutOrg(testEnv(), "test", (tx) =>
      tx.delete(session).where(eq(session.userId, extra.userId)),
    );
    await alarm(f);
    await waitFor(() => tab.closed !== null, "close");
    expect(tab.closed?.code).toBe(4401);
  });

  it("stamps versions in commit order, gap-free", async () => {
    const [x, y] = await db(f).addCases("alpha", 2, "Order");
    const head = async () =>
      withOrg(testEnv(), orgId(f.org), (tx) =>
        tx
          .select({ id: syncChanges.entityId, v: syncChanges.version })
          .from(syncChanges)
          .where(inArray(syncChanges.entityId, [x!, y!]))
          .orderBy(asc(syncChanges.version)),
      );
    // Transaction A writes first but commits last; B gets the lower version.
    const url = testEnv().DB.connectionString;
    const open = async (id: string) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      await client.query(
        `begin; set local role preprocess_app; select set_config('app.org_id', ${client.escapeLiteral(f.org)}, true)`,
      );
      await client.query("update cases set title = 'x' where id = $1", [id]);
      return client;
    };
    const a = await open(x!);
    const b = await open(y!);
    await b.query("commit");
    await a.query("commit");
    for (const client of [a, b]) {
      client.on("error", () => {});
      await client.end();
    }
    const order = await head();
    expect(order.map((r) => r.id)).toEqual([y, x]);
    expect(order[1]!.v).toBe(order[0]!.v + 1);
  });

  it("reports health", async () => {
    const health = await syncHealth(testEnv());
    expect(health.roundTripMs).not.toBeNull();
    expect(health.counts.hello).toBeGreaterThan(0);
  });
});
