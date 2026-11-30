// What a synced page needs besides its rows, returned with its sync seed so
// the page makes one call (design doc 11, Seeding). Each extra follows the
// access rules and keeps the fields of the endpoints it stands in for.

import type { Tx } from "@preprocess/db/client";
import {
  agentGrants,
  agents,
  groupMembers,
  groups,
} from "@preprocess/db/schema/access";
import { asc, eq, isNull } from "drizzle-orm";

import type { Caller } from "../caller.ts";
import { productionView } from "../deploy.ts";
import { listMembers } from "../routes/organization.ts";

export const PAGE_EXTRAS = ["access", "rights", "directory"] as const;

type Person = Extract<Caller, { type: "person" }>;

// The case rights the app worked out from GET /members, /groups and
// /groups/{id}: Owners and Admins assign cases and start any agent's,
// Developers start any agent's ("all"), and an operator group's members
// start that agent's, by slug.
const caseRights = async (tx: Tx, caller: Person) => {
  const canAssign = caller.role === "owner" || caller.role === "admin";
  const mine = await tx
    .select({
      isDevelopers: groups.isDevelopers,
      access: agentGrants.access,
      slug: agents.slug,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .leftJoin(agentGrants, eq(agentGrants.groupId, groups.id))
    .leftJoin(agents, eq(agents.id, agentGrants.agentId))
    .where(eq(groupMembers.userId, caller.userId));
  if (canAssign || mine.some((row) => row.isDevelopers))
    return { canAssign, operates: "all" as const };
  return {
    canAssign,
    operates: [
      ...new Set(
        mine.flatMap((row) =>
          row.access === "operator" && row.slug ? [row.slug] : [],
        ),
      ),
    ].sort(),
  };
};

// The case access the app worked out from those and GET /agents: the
// rights, met with the agents that aren't archived.
const caseAccess = async (tx: Tx, caller: Person) => {
  const { canAssign, operates } = await caseRights(tx, caller);
  const open = await tx
    .select({ slug: agents.slug })
    .from(agents)
    .where(isNull(agents.archivedAt))
    .orderBy(agents.slug);
  return {
    canAssign,
    startAgents: open
      .map((agent) => agent.slug)
      .filter((slug) => operates === "all" || operates.includes(slug)),
  };
};

// The people and groups cases name: GET /groups and GET /members, by name,
// with the fields the case list shows.
const caseDirectory = async (tx: Tx) => ({
  groups: await tx
    .select({ id: groups.id, slug: groups.slug, name: groups.name })
    .from(groups)
    .orderBy(asc(groups.name)),
  members: (await listMembers(tx)).map(
    ({ userId, name, email, groups: memberOf }) => ({
      userId,
      name,
      email,
      groups: memberOf,
    }),
  ),
});

// An agent's page header: GET /agents/{agent} with its production
// deployment as GET /agents/{agent}/deployments/{id} gives it, which every
// member may read. Null where those answer 404.
const pageAgent = async (tx: Tx, slug: string) => {
  const [agent] = await tx.select().from(agents).where(eq(agents.slug, slug));
  if (!agent) return null;
  const production = await productionView(tx, agent.id);
  return {
    id: agent.id,
    slug: agent.slug,
    productionBranch: agent.productionBranch,
    productionDeploymentId: production?.id ?? null,
    archived: agent.archivedAt !== null,
    production,
  };
};

export const pageExtras = async (
  tx: Tx,
  caller: Person,
  wanted: readonly (typeof PAGE_EXTRAS)[number][],
  agent: string | undefined,
) => ({
  access: wanted.includes("access") ? await caseAccess(tx, caller) : undefined,
  rights: wanted.includes("rights") ? await caseRights(tx, caller) : undefined,
  directory: wanted.includes("directory") ? await caseDirectory(tx) : undefined,
  agent: agent === undefined ? undefined : await pageAgent(tx, agent),
});
