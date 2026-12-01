// Change notices on the sync socket (design doc 11, Change notices): a write
// announces what it changed, and each connection hears only what its person
// may see. Agent notices follow access.ts like cases; settings notices follow
// the role that may open the page; nothing crosses organizations.

import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { agents } from "@preprocess/db/schema/access";
import type { ChangeKind } from "@preprocess/sync/protocol";
import { beforeAll, describe, expect, it } from "vitest";

import { pokeSync } from "../src/sync/publish.ts";
import { addMember, Client, testEnv } from "./helpers.ts";
import { createFixture, Tab, waitFor, type Fixture } from "./sync-harness.ts";

let f: Fixture;
let other: Fixture;
let gamma: string;
let owner: Tab;
let admin: Tab;
let memberTab: Tab;
let otherOwner: Tab;

// Every frame to a connection is sent in order, so once a tab hears the
// marker it has heard everything sent to it before.
const settle = (fixture: Fixture, tabs: Tab[]) => {
  for (const tab of tabs) tab.notices = [];
  return async () => {
    await pokeSync(testEnv(), fixture.org, ["directory"]);
    for (const tab of tabs)
      await waitFor(() => tab.notices.includes("directory"), "marker");
    return tabs.map((tab) =>
      tab.notices.filter((kind) => kind !== "directory"),
    );
  };
};

beforeAll(async () => {
  f = await createFixture("Noticeco");
  other = await createFixture("Faraway");
  gamma = newId("agent");
  await withOrg(testEnv(), orgId(f.org), (tx) =>
    tx
      .insert(agents)
      .values({ id: gamma, organizationId: f.org, slug: "gamma" }),
  );
  const adminUser = await addMember(f.owner, f.org, "Ada", "admin");
  owner = new Tab(f.owner, f.org);
  admin = new Tab(adminUser.client, f.org);
  memberTab = new Tab(f.member, f.org);
  otherOwner = new Tab(other.owner, other.org);
  for (const tab of [owner, admin, memberTab, otherOwner])
    expect(await tab.connect()).toBe(101);
});

describe("change notices", () => {
  it("announce an agent write to those who may see the agent", async () => {
    const done = settle(f, [owner, admin, memberTab]);
    const archived = await f.owner.call(
      `/v1/orgs/${f.org}/agents/gamma/archive`,
      {
        method: "POST",
      },
    );
    expect(archived.status).toBeLessThan(300);
    const [o, a, m] = await done();
    expect(o).toContain(`agents:${gamma}`);
    expect(a).toContain(`agents:${gamma}`);
    // The Member's groups have no grant on gamma.
    expect(m).toEqual([]);
  });

  it("send a Member notices for the agents they may see, never settings they can't open", async () => {
    const done = settle(f, [owner, admin, memberTab]);
    const put = await f.owner.call(`/v1/orgs/${f.org}/secrets/ERP_TOKEN`, {
      method: "PUT",
      body: { value: "s3cret-value" },
    });
    expect(put.status).toBe(200);
    const suite = await f.owner.call(
      `/v1/orgs/${f.org}/agents/alpha/eval-suites`,
      { method: "POST", body: { name: "Smoke" } },
    );
    expect(suite.status).toBeLessThan(300);
    const evaluations = `evaluations:${f.agents.alpha}`;
    const [o, a, m] = await done();
    expect(o).toEqual(["settings:secrets", evaluations]);
    expect(a).toEqual(["settings:secrets", evaluations]);
    expect(m).toEqual([evaluations]);
    // Notices name kinds only: no secret name or value on the pipe.
    for (const tab of [owner, admin, memberTab])
      expect(JSON.stringify(tab.frames)).not.toMatch(/ERP_TOKEN|s3cret|Smoke/);
  });

  it("keep Billing to Owners and admin pages to Owners and Admins", async () => {
    const done = settle(f, [owner, admin, memberTab]);
    const kinds: ChangeKind[] = [
      "settings:billing",
      "settings:secrets",
      "settings:api-keys",
      "settings:members",
      `deployments:${f.agents.beta}`,
      `deployments:${f.agents.alpha}`,
    ];
    await pokeSync(testEnv(), f.org, kinds);
    const [o, a, m] = await done();
    expect(o).toEqual(kinds);
    expect(a).toEqual(kinds.filter((k) => k !== "settings:billing"));
    expect(m).toEqual(["settings:members", `deployments:${f.agents.alpha}`]);
  });

  it("announce a deleted suite to those who may see its agent", async () => {
    const made = await f.owner.call<{ id: string }>(
      `/v1/orgs/${f.org}/agents/beta/eval-suites`,
      { method: "POST", body: { name: "Gone soon" } },
    );
    expect(made.status).toBeLessThan(300);
    const done = settle(f, [owner, admin, memberTab]);
    const deleted = await f.owner.call(
      `/v1/orgs/${f.org}/eval-suites/${made.body.id}`,
      { method: "DELETE" },
    );
    expect(deleted.status).toBe(204);
    const [o, a, m] = await done();
    // The suite's row is gone, so the route names its agent.
    expect(o).toEqual([`evaluations:${f.agents.beta}`]);
    expect(a).toEqual([`evaluations:${f.agents.beta}`]);
    // The Member's groups have no grant on beta.
    expect(m).toEqual([]);
  });

  it("tell the writer what changed, and name its tab only to its own connections", async () => {
    const tab = Object.assign(
      new Client(testEnv(), { "x-preprocess-origin": "tab-1" }),
      { cookie: f.owner.cookie },
    );
    const done = settle(f, [owner, admin]);
    const from = [owner.frames.length, admin.frames.length];
    const put = await tab.call(`/v1/orgs/${f.org}/secrets/TAB_TOKEN`, {
      method: "PUT",
      body: { value: "x" },
    });
    expect(put.status).toBe(200);
    expect(put.headers.get("x-preprocess-changed")).toBe("settings:secrets");
    await done();
    const [o, a] = [owner, admin].map((t, i) =>
      t.frames
        .slice(from[i])
        .filter(
          (frame) =>
            frame.t === "changed" && !frame.kinds.includes("directory"),
        ),
    );
    // The owner's tabs hear which tab wrote; another person never does.
    expect(o).toEqual([
      { t: "changed", kinds: ["settings:secrets"], origin: "tab-1" },
    ]);
    expect(a).toEqual([{ t: "changed", kinds: ["settings:secrets"] }]);
  });

  it("name no tab, and return no kinds, for a write without one, a malformed one, or a failed write", async () => {
    const odd = Object.assign(
      new Client(testEnv(), { "x-preprocess-origin": "not a tab id!" }),
      { cookie: f.owner.cookie },
    );
    const done = settle(f, [owner]);
    const from = owner.frames.length;
    const put = await odd.call(`/v1/orgs/${f.org}/secrets/ODD_ORIGIN`, {
      method: "PUT",
      body: { value: "x" },
    });
    expect(put.status).toBe(200);
    expect(put.headers.get("x-preprocess-changed")).toBeNull();
    const plain = await f.owner.call(`/v1/orgs/${f.org}/secrets/PLAIN`, {
      method: "PUT",
      body: { value: "x" },
    });
    expect(plain.status).toBe(200);
    expect(plain.headers.get("x-preprocess-changed")).toBeNull();
    const refused = await f.member.call(`/v1/orgs/${f.org}/secrets/NOPE`, {
      method: "PUT",
      body: { value: "x" },
    });
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-preprocess-changed")).toBeNull();
    await done();
    const changed = owner.frames
      .slice(from)
      .filter((frame) => frame.t === "changed");
    expect(changed.length).toBeGreaterThan(0);
    for (const frame of changed) expect(frame).not.toHaveProperty("origin");
  });

  it("drop kinds the protocol doesn't define", async () => {
    const done = settle(f, [owner]);
    await pokeSync(testEnv(), f.org, [
      "settings:nope",
      "agents:",
      "rows:x",
      "settings",
    ] as unknown as ChangeKind[]);
    expect(await done()).toEqual([[]]);
  });

  it("never cross organizations", async () => {
    const done = settle(other, [otherOwner]);
    await pokeSync(testEnv(), f.org, [
      "settings:billing",
      `agents:${f.agents.alpha}`,
    ]);
    await f.owner.call(`/v1/orgs/${f.org}/secrets/OTHER`, {
      method: "PUT",
      body: { value: "x" },
    });
    // A notice naming another organization's agent reaches nobody there.
    await pokeSync(testEnv(), other.org, [`agents:${f.agents.alpha}`]);
    expect(await done()).toEqual([[]]);
    expect(
      otherOwner.frames.some(
        (frame) =>
          frame.t === "changed" &&
          frame.kinds.some((kind) => kind.includes(f.agents.alpha)),
      ),
    ).toBe(false);
  });
});
