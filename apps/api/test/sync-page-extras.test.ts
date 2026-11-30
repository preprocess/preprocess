// A synced page's extras with its seed (design doc 11, Seeding): GET
// /sync/seed?with=access,directory gives each person the case access the app
// worked out from GET /members, /groups, /groups/{id} and /agents, and the
// directory GET /groups and GET /members give, only for their own
// organization.

import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import {
  agentGrants,
  agents,
  groupMembers,
  groups,
} from "@preprocess/db/schema/access";
import { deployments } from "@preprocess/db/schema/deployments";
import type { ServerMessage } from "@preprocess/sync/protocol";
import { beforeAll, describe, expect, it } from "vitest";

import { pokeSync } from "../src/sync/publish.ts";
import type { Client } from "./helpers.ts";
import { addMember, createOrganization, signUp, testEnv } from "./helpers.ts";

const env = testEnv();
let org: string;
let otherOrg: string;
let outsider: Client;
const deploymentId = newId("deployment");
const people: Record<string, Client> = {};

type Page = {
  frames: ServerMessage[] | null;
  agent?: object | null;
  access?: { canAssign: boolean; startAgents: string[] };
  rights?: { canAssign: boolean; operates: "all" | string[] };
  directory?: {
    groups: { id: string; slug: string; name: string }[];
    members: {
      userId: string;
      name: string;
      email: string;
      groups: { id: string; slug: string; name: string }[];
    }[];
  };
};

beforeAll(async () => {
  const owner = await signUp("Pia Owner", env);
  people.owner = owner.client;
  org = await createOrganization(owner.client, "Extrasco");
  const dev = await addMember(owner.client, org, "Dov Developer");
  people.developer = dev.client;
  const op = await addMember(owner.client, org, "Ola Operator");
  people.operator = op.client;
  const view = await addMember(owner.client, org, "Val Viewer");
  people.viewer = view.client;
  people.ungranted = (
    await addMember(owner.client, org, "Uli Ungranted")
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
    await tx.insert(agents).values([
      { id: ids.visible, organizationId: org, slug: "visible" },
      { id: ids.hidden, organizationId: org, slug: "hidden" },
      {
        id: ids.retired,
        organizationId: org,
        slug: "retired",
        archivedAt: new Date(),
      },
    ]);
    const [ops, views, others] = [
      newId("group"),
      newId("group"),
      newId("group"),
    ];
    await tx.insert(groups).values([
      { id: ops, organizationId: org, slug: "ops", name: "Ops" },
      { id: views, organizationId: org, slug: "views", name: "Views" },
      { id: others, organizationId: org, slug: "others", name: "Others" },
    ]);
    const grant = (
      agentId: string,
      groupId: string,
      access: "operator" | "viewer",
    ) => ({ organizationId: org, agentId, groupId, access, grantedBy: "test" });
    await tx
      .insert(agentGrants)
      .values([
        grant(ids.visible, ops, "operator"),
        grant(ids.retired, ops, "operator"),
        grant(ids.hidden, views, "viewer"),
        grant(ids.hidden, others, "operator"),
      ]);
    await tx.insert(deployments).values({
      id: deploymentId,
      organizationId: org,
      agentId: ids.visible,
      environment: "production",
      status: "ready",
      bundleSha256: "00",
      sdkVersion: "0.1.0",
      manifest: { model: "m", reasoning: "low", tools: [], secrets: [] },
      source: "cli",
      createdBy: owner.userId,
      promotedAt: new Date(),
    });
    await tx.insert(groupMembers).values([
      { organizationId: org, groupId: ops, userId: op.userId },
      { organizationId: org, groupId: views, userId: view.userId },
    ]);
  });
  await pokeSync(env, org);

  outsider = (await signUp("Oz Outsider", env)).client;
  otherOrg = await createOrganization(outsider, "Elsewhereco");
  await outsider.call(`/v1/orgs/${otherOrg}/groups`, {
    method: "POST",
    body: JSON.stringify({ name: "Elsewhere team" }),
  });
});

const get = async <T>(who: Client, path: string) => {
  const response = await who.call<T>(`/v1/orgs/${org}${path}`);
  expect(response.status).toBe(200);
  return response.body;
};

const page = (who: Client, query: string) =>
  get<Page>(who, `/sync/seed?entities=case,agent,inbox&${query}`);

// Case rights and access as the app worked them out before (case-api.ts,
// caseRights and caseAccess), from the endpoints the extras stand in for.
const rightsFromEndpoints = async (who: Client) => {
  const [session, members, groupList] = await Promise.all([
    who.call<{ user: { id: string } }>("/api/auth/get-session"),
    get<{ userId: string; role: string; groups: { id: string }[] }[]>(
      who,
      "/members",
    ),
    get<{ id: string; isDevelopers: boolean }[]>(who, "/groups"),
  ]);
  const me = members.find((m) => m.userId === session.body.user.id)!;
  const canAssign = me.role === "owner" || me.role === "admin";
  const mine = new Set(me.groups.map((g) => g.id));
  if (canAssign || groupList.some((g) => g.isDevelopers && mine.has(g.id)))
    return { canAssign, operates: "all" as const };
  const grants = (
    await Promise.all(
      [...mine].map((id) =>
        get<{ grants: { agentSlug: string; access: string }[] }>(
          who,
          `/groups/${id}`,
        ),
      ),
    )
  ).flatMap((detail) => detail.grants);
  const operates = grants
    .filter((g) => g.access === "operator")
    .map((g) => g.agentSlug);
  return { canAssign, operates: [...new Set(operates)].sort() };
};

const fromEndpoints = async (who: Client) => {
  const [{ canAssign, operates }, agentList] = await Promise.all([
    rightsFromEndpoints(who),
    get<{ slug: string; archived: boolean }[]>(who, "/agents"),
  ]);
  const open = agentList.filter((a) => !a.archived).map((a) => a.slug);
  return {
    canAssign,
    startAgents: open.filter(
      (slug) => operates === "all" || operates.includes(slug),
    ),
  };
};

describe("the sync seed's page extras", () => {
  it.each([
    ["owner", true, ["hidden", "visible"]],
    ["developer", false, ["hidden", "visible"]],
    ["operator", false, ["visible"]],
    ["viewer", false, []],
    ["ungranted", false, []],
  ] as const)(
    "gives the %s the case access the endpoints give",
    async (role, canAssign, startAgents) => {
      const who = people[role]!;
      const { access } = await page(who, "need=case&with=access");
      expect(access).toEqual({ canAssign, startAgents });
      expect(access).toEqual(await fromEndpoints(who));
    },
  );

  it.each([
    ["owner", true, "all"],
    ["developer", false, "all"],
    ["operator", false, ["retired", "visible"]],
    ["viewer", false, []],
    ["ungranted", false, []],
  ] as const)(
    "gives the %s the case rights the endpoints give",
    async (role, canAssign, operates) => {
      const who = people[role]!;
      const { rights } = await page(who, "need=agent&with=rights");
      expect(rights).toEqual({ canAssign, operates });
      expect(rights).toEqual(await rightsFromEndpoints(who));
    },
  );

  it.each(["owner", "operator", "ungranted"])(
    "gives the %s GET /groups and GET /members as the directory",
    async (role) => {
      const who = people[role]!;
      const [{ directory }, groupList, members] = await Promise.all([
        page(who, "need=case&with=directory"),
        get<{ id: string; slug: string; name: string }[]>(who, "/groups"),
        get<
          {
            userId: string;
            name: string;
            email: string;
            groups: { id: string; slug: string; name: string }[];
          }[]
        >(who, "/members"),
      ]);
      expect(directory).toEqual({
        groups: groupList.map(({ id, slug, name }) => ({ id, slug, name })),
        members: members.map(({ userId, name, email, groups: g }) => ({
          userId,
          name,
          email,
          groups: g,
        })),
      });
      expect(directory!.groups.map((g) => g.name)).not.toContain(
        "Elsewhere team",
      );
      expect(directory!.members.map((m) => m.name)).not.toContain(
        "Oz Outsider",
      );
    },
  );

  it.each([
    ["case", "access,directory"],
    ["agent", "rights"],
    ["inbox", "directory"],
  ])(
    "carries the same %s frames with and without extras",
    async (need, extra) => {
      const who = people.operator!;
      const [plain, extras] = await Promise.all([
        page(who, `need=${need}`),
        page(who, `need=${need}&with=${extra}`),
      ]);
      expect(plain.frames).not.toBeNull();
      expect(extras.frames).toEqual(plain.frames);
      expect(plain).not.toHaveProperty("access");
      expect(plain).not.toHaveProperty("rights");
      expect(plain).not.toHaveProperty("directory");
      expect(extras).not.toHaveProperty("agent");
    },
  );

  it("gives only the extras to a tab that holds its rows", async () => {
    const body = await page(people.owner!, "need=&with=access,directory");
    expect(body.frames).toBeNull();
    expect(body.access?.canAssign).toBe(true);
    expect(body.directory?.members.length).toBe(5);
  });

  it.each(["owner", "viewer", "ungranted"])(
    "gives the %s the agent GET /agents/{agent} gives",
    async (role) => {
      const who = people[role]!;
      const [{ agent }, endpoint] = await Promise.all([
        page(who, "need=&agent=hidden"),
        get<object>(who, "/agents/hidden"),
      ]);
      expect(agent).toEqual({ ...endpoint, production: null });
    },
  );

  it("gives the agent's production deployment as GET /deployments/{id} does", async () => {
    const who = people.viewer!;
    const [{ agent }, endpoint, production] = await Promise.all([
      page(who, "need=&agent=visible"),
      get<{ productionDeploymentId: string | null }>(who, "/agents/visible"),
      get<object>(who, `/agents/visible/deployments/${deploymentId}`),
    ]);
    expect(endpoint.productionDeploymentId).toBe(deploymentId);
    expect(agent).toEqual({ ...endpoint, production });
  });

  it("gives a null agent where GET /agents/{agent} is a 404", async () => {
    const missing = await people.owner!.call(`/v1/orgs/${org}/agents/nowhere`);
    expect(missing.status).toBe(404);
    const { agent } = await page(people.owner!, "need=&agent=nowhere");
    expect(agent).toBeNull();
  });

  it("refuses another organization's member", async () => {
    const response = await outsider.call(
      `/v1/orgs/${org}/sync/seed?need=&with=access,directory`,
    );
    expect([403, 404]).toContain(response.status);
  });
});
