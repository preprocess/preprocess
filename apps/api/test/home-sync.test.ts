// Home worked out in the browser (stage C3, design doc 11): for each role,
// the app's computation over the person's sync seed and GET
// /home?omit=synced gives what GET /home gives from Postgres, never more
// than the person may see, and the synced mode skips what the rows cover.

import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import {
  agentGrants,
  agents,
  groupMembers,
  groups,
} from "@preprocess/db/schema/access";
import { cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import type { ServerMessage, SyncCase } from "@preprocess/sync/protocol";
import { beforeAll, describe, expect, it } from "vitest";

import { homeFromRows } from "../../app/src/features/home/home-rows.ts";
import type {
  HomeBase,
  HomeData,
} from "../../app/src/features/home/home-types.ts";
import { pokeSync } from "../src/sync/publish.ts";
import type { Client } from "./helpers.ts";
import { addMember, createOrganization, signUp, testEnv } from "./helpers.ts";

const env = testEnv();
let org: string;
const people: Record<string, Client> = {};
let hiddenAgent: string;

const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

beforeAll(async () => {
  const owner = await signUp("Hana Owner", env);
  people.owner = owner.client;
  org = await createOrganization(owner.client, "Homesyncco");
  const dev = await addMember(owner.client, org, "Dee Developer");
  people.developer = dev.client;
  const op = await addMember(owner.client, org, "Otto Operator");
  people.operator = op.client;
  const view = await addMember(owner.client, org, "Vic Viewer");
  people.viewer = view.client;
  people.ungranted = (
    await addMember(owner.client, org, "Una Ungranted")
  ).client;

  const list = await owner.client.call<{ id: string; isDevelopers: boolean }[]>(
    `/v1/orgs/${org}/groups`,
  );
  const developers = list.body.find((g) => g.isDevelopers)!;
  await owner.client.call(
    `/v1/orgs/${org}/groups/${developers.id}/members/${dev.userId}`,
    { method: "PUT" },
  );

  await withOrg(env, orgId(org), async (tx) => {
    const ids = {
      visible: newId("agent"),
      hidden: newId("agent"),
      retired: newId("agent"),
    };
    hiddenAgent = ids.hidden;
    await tx.insert(agents).values([
      { id: ids.visible, organizationId: org, slug: "visible" },
      { id: ids.hidden, organizationId: org, slug: "hidden" },
      {
        id: ids.retired,
        organizationId: org,
        slug: "retired",
        archivedAt: ago(1),
      },
    ]);
    const deploy = (
      agent: string,
      environment: "production" | "preview",
      status: "ready" | "failed" | "building",
      promoted: boolean,
      hours: number,
    ) => ({
      id: newId("deployment"),
      organizationId: org,
      agentId: agent,
      environment,
      status,
      bundleSha256: "00",
      sdkVersion: "0.1.0",
      manifest: {},
      source: "cli" as const,
      createdBy: owner.userId,
      createdAt: ago(hours),
      promotedAt: promoted ? ago(hours) : null,
    });
    const prod = deploy(ids.visible, "production", "ready", true, 30);
    const preview = deploy(ids.visible, "preview", "building", false, 2);
    const failedDeploy = deploy(ids.hidden, "production", "failed", false, 5);
    await tx
      .insert(deployments)
      .values([
        prod,
        preview,
        failedDeploy,
        deploy(ids.retired, "production", "ready", true, 40),
      ]);
    const kase = (
      agent: string,
      deployment: string,
      status: SyncCase["status"],
      created: number,
      updated: number,
      completed: number | null = null,
    ) => ({
      id: newId("case"),
      organizationId: org,
      agentId: agent,
      deploymentId: deployment,
      status,
      source: "api" as const,
      title: `${status} ${created}h`,
      createdAt: ago(created),
      updatedAt: ago(updated),
      completedAt: completed === null ? null : ago(completed),
    });
    await tx
      .insert(cases)
      .values([
        kase(ids.visible, prod.id, "running", 1.5, 0.5),
        kase(ids.visible, prod.id, "waiting", 3.5, 2.5),
        kase(ids.visible, prod.id, "completed", 6.5, 4.5, 4.5),
        kase(ids.visible, prod.id, "completed", 50, 49, 49),
        kase(ids.visible, prod.id, "failed", 10.5, 9.5),
        kase(ids.visible, prod.id, "failed", 70, 60),
        kase(ids.visible, preview.id, "running", 0.5, 0.25),
        kase(ids.visible, prod.id, "completed", 30, 7.5, 28),
        kase(ids.hidden, failedDeploy.id, "failed", 12.5, 11.5),
        kase(ids.hidden, failedDeploy.id, "waiting", 2.25, 1.75),
        kase(ids.hidden, failedDeploy.id, "completed", 20.5, 18.5, 18.5),
      ]);
    const [ops, views] = [newId("group"), newId("group")];
    await tx.insert(groups).values([
      { id: ops, organizationId: org, slug: "ops", name: "Ops" },
      { id: views, organizationId: org, slug: "views", name: "Views" },
    ]);
    await tx.insert(agentGrants).values([
      {
        organizationId: org,
        agentId: ids.visible,
        groupId: ops,
        access: "operator",
        grantedBy: "test",
      },
      {
        organizationId: org,
        agentId: ids.visible,
        groupId: views,
        access: "viewer",
        grantedBy: "test",
      },
    ]);
    await tx.insert(groupMembers).values([
      { organizationId: org, groupId: ops, userId: op.userId },
      { organizationId: org, groupId: views, userId: view.userId },
    ]);
  });
  await pokeSync(env, org);
});

const get = async <T>(who: Client, path: string) => {
  const response = await who.call<T>(`/v1/orgs/${org}${path}`);
  expect(response.status).toBe(200);
  return response.body;
};

const rowsOf = (frames: ServerMessage[] | null) => {
  expect(frames).not.toBeNull();
  const rows = (frames ?? []).flatMap((f) => (f.t === "rows" ? f.rows : []));
  return {
    cases: rows.flatMap((r) => (r.entity === "case" ? [r.data] : [])),
    agents: rows.flatMap((r) => (r.entity === "agent" ? [r.data] : [])),
  };
};

// What the browser shows for a person, and what GET /home says.
const both = async (who: Client) => {
  const [full, base, seed] = await Promise.all([
    get<HomeData & { deploys: number | null }>(who, "/home"),
    get<HomeBase>(who, "/home?omit=synced"),
    get<{ frames: ServerMessage[] | null }>(
      who,
      "/sync/seed?entities=case,agent,inbox&need=case,agent,inbox",
    ),
  ]);
  const rows = rowsOf(seed.frames);
  const browser = homeFromRows(base, rows.cases, rows.agents, Date.now());
  const { deploys: _deploys, ...server } = full;
  return { server, browser, base, rows };
};

// The 24-hour windows start a few milliseconds apart; the seeded times sit
// well away from every hour boundary.
const comparable = (home: HomeData) => ({
  ...home,
  activity: home.activity && { hours: home.activity.hours },
});

describe("Home from synced rows", () => {
  it("offers a new organization's Owner their first agent", async () => {
    const owner = await signUp("Nia New", env);
    const fresh = await createOrganization(owner.client, "Freshco");
    const call = <T>(path: string) =>
      owner.client.call<T>(`/v1/orgs/${fresh}${path}`).then((r) => r.body);
    const [full, base, seed] = await Promise.all([
      call<HomeData & { deploys: number | null }>("/home"),
      call<HomeBase>("/home?omit=synced"),
      call<{ frames: ServerMessage[] | null }>(
        "/sync/seed?entities=case,agent,inbox&need=case,agent,inbox",
      ),
    ]);
    const rows = rowsOf(seed.frames);
    const browser = homeFromRows(base, rows.cases, rows.agents, Date.now());
    const { deploys: _deploys, ...server } = full;
    expect(base.cards.map((c) => c.card)).not.toContain("deploy-first-agent");
    expect(browser.cards.map((c) => c.card)).toContain("deploy-first-agent");
    expect(comparable(browser)).toEqual(comparable(server));
  });

  it.each(["owner", "developer", "operator", "viewer", "ungranted"])(
    "matches GET /home for the %s",
    async (role) => {
      const { server, browser } = await both(people[role]!);
      expect(comparable(browser)).toEqual(comparable(server));
    },
  );

  it("names the organization's groups only with omit=synced", async () => {
    const who = people.operator!;
    const { server, base } = await both(who);
    const listed = await get<{ id: string; slug: string; name: string }[]>(
      who,
      "/groups",
    );
    expect(listed.length).toBeGreaterThan(0);
    expect(base.groups).toEqual(
      listed.map(({ id, slug, name }) => ({ id, slug, name })),
    );
    expect(server).not.toHaveProperty("groups");
  });

  it("counts and lists only the agents the person may see", async () => {
    const { browser, rows } = await both(people.operator!);
    expect(rows.cases.some((c) => c.agentId === hiddenAgent)).toBe(false);
    expect(rows.agents.map((a) => a.slug)).toEqual(["visible"]);
    expect(browser.today).toMatchObject({ running: 2, waiting: 1, done: 2 });
    expect(browser.cases?.items.map((c) => c.agent.slug)).not.toContain(
      "hidden",
    );
    expect(browser.agents).toBeNull();
    expect(browser.activity).toBeNull();

    const ungranted = await both(people.ungranted!);
    expect(ungranted.rows.cases).toEqual([]);
    expect(ungranted.browser.today).toBeNull();
    expect(ungranted.browser.cases).toBeNull();
  });

  it("works out the case cards and counts the server leaves out", async () => {
    const { browser, base } = await both(people.developer!);
    expect(base.cases).toBeNull();
    expect(base.today).toBeNull();
    expect(base.activity).toBeNull();
    expect(base.agents?.items.every((a) => a.hours.length === 0)).toBe(true);
    expect(base.cards.map((c) => c.card)).not.toContain("review-failed-cases");
    expect(base.deploys).toBe(2);
    expect(browser.today).toMatchObject({
      running: 2,
      waiting: 2,
      done: 3,
      failed: 2,
      deploys: 2,
    });
    expect(
      browser.cards.find((c) => c.card === "review-failed-cases"),
    ).toMatchObject({ count: 2 });
    expect(
      browser.agents?.items.map((a) => [a.slug, a.status, a.live]),
    ).toEqual([
      ["visible", "building", true],
      ["hidden", "failed", false],
    ]);
  });
});
