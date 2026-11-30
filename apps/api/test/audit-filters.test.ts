// The audit log's filters and its stored last verification (PRE-187, Audit &
// data): readable by Owners and Admins of the organization only, like the log.

import { beforeAll, describe, expect, it } from "vitest";

import { anchorDay, dayOf, manifestKey } from "../src/audit-anchor.ts";
import type { AuditManifest } from "../src/audit-anchor.ts";
import {
  addMember,
  Client,
  createOrganization,
  signUp,
  testEnv,
} from "./helpers.ts";

type Event = {
  seq: number;
  action: string;
  actorType: string;
  actorId: string;
  targetId: string | null;
};
type Page = { events: Event[]; next: number | null };
type Verification = {
  ok: boolean;
  checkedThroughSeq: number;
  anchorsChecked: number;
  firstBreak?: { seq: number; reason: string; day: string | null };
  verifiedAt: string;
} | null;

let owner: Awaited<ReturnType<typeof signUp>>;
let admin: Client;
let member: Client;
let key: Client;
let org: string;
let legal: string;

const events = (client: Client, query: string) =>
  client.call<Page>(`/v1/orgs/${org}/audit-events?${query}`);

beforeAll(async () => {
  owner = await signUp("Filterer");
  org = await createOrganization(owner.client, "Filtered");
  admin = (await addMember(owner.client, org, "Admin", "admin")).client;
  member = (await addMember(owner.client, org, "Plain")).client;
  legal = (
    await owner.client.call<{ id: string }>(`/v1/orgs/${org}/groups`, {
      body: { name: "Legal" },
    })
  ).body.id;
  const created = await owner.client.call<{ key: string }>(
    "/api/auth/api-key/create",
    { body: { name: "ci-deploy", organizationId: org } },
  );
  key = new Client(testEnv(), {
    authorization: `Bearer ${created.body.key}`,
  });
  await key.call(`/v1/orgs/${org}/groups`, { body: { name: "Ops" } });
});

describe("audit log filters", () => {
  it("narrow by kind of actor and by actor", async () => {
    const byKey = await events(owner.client, "actorType=api_key");
    expect(byKey.status).toBe(200);
    expect(byKey.body.events.map((e) => e.action)).toContain("group.created");
    expect(byKey.body.events.every((e) => e.actorType === "api_key")).toBe(
      true,
    );

    const people = await events(owner.client, "actorType=person");
    expect(people.body.events.length).toBeGreaterThan(0);
    expect(people.body.events.every((e) => e.actorType === "person")).toBe(
      true,
    );

    const mine = await events(
      owner.client,
      `actor=${owner.userId}&actionGroup=people`,
    );
    expect(mine.body.events.map((e) => e.action)).toContain("group.created");
    expect(
      mine.body.events.every(
        (e) =>
          e.actorId === owner.userId && !e.action.startsWith("organization."),
      ),
    ).toBe(true);
  });

  it("narrow by action group", async () => {
    const people = await events(owner.client, "actionGroup=people");
    const actions = people.body.events.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "member.added",
        "invitation.created",
        "group.created",
      ]),
    );
    expect(actions).not.toContain("organization.created");
    const settings = await events(owner.client, "actionGroup=organization");
    expect(settings.body.events.map((e) => e.action)).toContain(
      "organization.created",
    );
    expect((await events(owner.client, "actionGroup=everything")).status).toBe(
      400,
    );
  });

  it("search actions and targets, case-insensitively and literally", async () => {
    const found = await events(owner.client, "search=GROUP.CREATED");
    expect(found.body.events.length).toBe(2);
    expect(found.body.events.every((e) => e.action === "group.created")).toBe(
      true,
    );
    const target = await events(owner.client, `search=${legal}`);
    expect(target.body.events.map((e) => e.targetId)).toContain(legal);
    expect(target.body.events.every((e) => e.targetId === legal)).toBe(true);
    // % and _ are text, not wildcards.
    expect((await events(owner.client, "search=%25")).body.events).toEqual([]);
    expect(
      (await events(owner.client, "search=group_created")).body.events,
    ).toEqual([]);
  });

  it("narrow by time", async () => {
    const later = encodeURIComponent(
      new Date(Date.now() + 3_600_000).toISOString(),
    );
    const earlier = encodeURIComponent(
      new Date(Date.now() - 3_600_000).toISOString(),
    );
    expect((await events(owner.client, `from=${later}`)).body.events).toEqual(
      [],
    );
    expect((await events(owner.client, `to=${earlier}`)).body.events).toEqual(
      [],
    );
    expect(
      (await events(owner.client, `from=${earlier}`)).body.events.length,
    ).toBeGreaterThan(0);
  });

  it("page newest first with before", async () => {
    const all = await events(owner.client, "order=asc");
    const seqs = all.body.events.map((e) => e.seq);
    const first = await events(owner.client, "order=desc&limit=2");
    expect(first.body.events.map((e) => e.seq)).toEqual(
      seqs.slice(-2).reverse(),
    );
    expect(first.body.next).toBe(seqs.at(-2));
    const second = await events(
      owner.client,
      `order=desc&limit=2&before=${first.body.next}`,
    );
    expect(second.body.events.map((e) => e.seq)).toEqual(
      seqs.slice(-4, -2).reverse(),
    );
    // Oldest first stays the default.
    expect((await events(owner.client, "limit=2")).body.events[0]?.seq).toBe(1);
  });

  it("stay Owner and Admin only", async () => {
    expect(
      (await events(admin, "actionGroup=people&search=group")).status,
    ).toBe(200);
    expect(
      (await events(member, "actionGroup=people&search=group")).status,
    ).toBe(403);
    expect((await events(member, "actorType=person")).status).toBe(403);
  });

  it("never reach another organization's events", async () => {
    const other = await signUp("Outsider");
    const otherOrg = await createOrganization(other.client, "Elsewhere");
    const theirs = (
      await other.client.call<{ id: string }>(`/v1/orgs/${otherOrg}/groups`, {
        body: { name: "Legal" },
      })
    ).body.id;
    expect(
      (
        await other.client.call(
          `/v1/orgs/${org}/audit-events?search=group&actionGroup=people`,
        )
      ).status,
    ).toBe(403);
    const ours = await events(owner.client, "search=group.created");
    expect(ours.body.events.map((e) => e.targetId)).not.toContain(theirs);
    expect(
      (await events(owner.client, `search=${theirs}`)).body.events,
    ).toEqual([]);
  });
});

describe("the last verification", () => {
  it("is kept per organization and read by Owners and Admins only", async () => {
    const fresh = await signUp("Verifier");
    const own = await createOrganization(fresh.client, "Verified");
    const helper = (await addMember(fresh.client, own, "Helper", "admin"))
      .client;
    const plain = (await addMember(fresh.client, own, "Viewer")).client;
    const read = (client: Client, id = own) =>
      client.call<Verification>(`/v1/orgs/${id}/audit-events/verification`);

    expect((await read(fresh.client)).body).toBeNull();
    expect((await read(plain)).status).toBe(403);

    const before = Date.now();
    await anchorDay(fresh.client.environment, own, dayOf(new Date()));
    const ran = await helper.call(`/v1/orgs/${own}/audit-events/verify`, {
      body: {},
    });
    expect(ran.status).toBe(200);
    const kept = await read(fresh.client);
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({
      ok: true,
      checkedThroughSeq: 5,
      anchorsChecked: 1,
    });
    expect(Date.parse(kept.body!.verifiedAt)).toBeGreaterThanOrEqual(
      before - 1000,
    );
    expect((await read(helper)).body).toEqual(kept.body);
    expect((await read(plain)).status).toBe(403);
    // Another organization's Owner can't read it, and their own is unset.
    expect((await read(owner.client)).status).toBe(403);
    expect((await read(owner.client, org)).body).toBeNull();
  });

  it("records where a broken chain breaks", async () => {
    const fresh = await signUp("Breaker");
    const own = await createOrganization(fresh.client, "Broken");
    const environment = fresh.client.environment;
    const day = dayOf(new Date());
    const manifest = await anchorDay(environment, own, day);
    await environment.AUDIT.put(
      manifestKey(own, day),
      JSON.stringify({
        ...manifest,
        headHash: "0".repeat(64),
      } satisfies AuditManifest),
    );
    await fresh.client.call(`/v1/orgs/${own}/audit-events/verify`, {
      body: {},
    });
    const kept = await fresh.client.call<Verification>(
      `/v1/orgs/${own}/audit-events/verification`,
    );
    expect(kept.body).toMatchObject({
      ok: false,
      firstBreak: { reason: "anchor_mismatch", day },
    });
  });
});
