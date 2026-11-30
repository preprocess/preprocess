// The home page (PRE-178): for the signed-in person, which of the
// organization's roles they hold, the cards they have to act on, and small
// previews of the pages they use. Everything is computed on read from state
// other routes own; only first-time card dismissals are stored here. Items
// waiting on the person come from the inbox, and billing from /billing.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { withOrg, withoutOrgRead } from "@preprocess/db/client";
import type { Tx } from "@preprocess/db/client";
import {
  agentGrants,
  agents,
  groupMembers,
  groups,
} from "@preprocess/db/schema/access";
import {
  invitation,
  member,
  organization,
  session,
  ssoProvider,
  user,
} from "@preprocess/db/schema/auth";
import { seatActivity } from "@preprocess/db/schema/billing";
import { cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { evalRuns } from "@preprocess/db/schema/evals";
import { githubBuilds, githubLinks } from "@preprocess/db/schema/github";
import { homeDismissals } from "@preprocess/db/schema/home";
import { mcpConnections, mcpServers } from "@preprocess/db/schema/mcp";
import { runMode } from "@preprocess/runmode";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

import { visibleAgents } from "../access.ts";
import type { Caller, OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import { cloudPlan, planRequired } from "../billing.ts";
import { getPlan } from "../plan.ts";
import type { Plan } from "../plan.ts";
import { countSeats } from "../seats.ts";

const OrgParam = z.object({ org: z.string() });

// add-payment-method is decided in the app from /billing, so it is only
// listed here to be dismissed.
export const SETUP_CARDS = [
  "deploy-first-agent",
  "invite-team",
  "create-group",
  "add-payment-method",
  "set-up-sso",
  "install-cli",
  "deploy-template",
  "run-test-case",
  "connect-mcp",
  "link-repository",
  "open-first-case",
] as const;
type SetupCard = (typeof SETUP_CARDS)[number];

// Stored like a dismissal once the person closes the finished setup.
const SETUP_DONE = "setup-done";
// An organization this young keeps its setup Home after its first agent
// goes live, until the person closes it.
const NEW_ORG = 30 * 24 * 60 * 60 * 1000;

const SETUP_STEPS = [
  "deploy",
  "invite",
  "payment",
  "group",
  "sso",
  "cli",
  "case",
] as const;

// Single sign-on providers by issuer host, for the setup step's line; any
// other provider shows its host.
const SSO_NAMES: [suffix: string, name: string][] = [
  ["okta.com", "Okta"],
  ["oktapreview.com", "Okta"],
  ["microsoftonline.com", "Entra ID"],
  ["windows.net", "Entra ID"],
  ["google.com", "Google Workspace"],
  ["onelogin.com", "OneLogin"],
  ["auth0.com", "Auth0"],
  ["jumpcloud.com", "JumpCloud"],
  ["pingone.com", "PingOne"],
];

const ssoName = (issuer: string) => {
  let host: string;
  try {
    host = new URL(issuer).hostname;
  } catch {
    return issuer;
  }
  return (
    SSO_NAMES.find(
      ([suffix]) => host === suffix || host.endsWith(`.${suffix}`),
    )?.[1] ?? host
  );
};

export const BROKEN_CARDS = [
  "fix-failed-deploy",
  "reconnect-mcp",
  "add-missing-secret",
  "review-failed-cases",
  "review-eval-regression",
  "fix-directory-sync",
  "renew-license",
  "review-invitations",
] as const;
type BrokenCard = (typeof BROKEN_CARDS)[number];

const AgentRef = z.object({ id: z.string(), slug: z.string() });

const Card = z
  .object({
    id: z.string().openapi({
      description: "The card, then the object it is about, if any",
    }),
    card: z.enum([...SETUP_CARDS, ...BROKEN_CARDS]),
    kind: z.enum(["setup", "broken"]).openapi({
      description: "Setup cards are first-time cards and can be dismissed",
    }),
    agent: AgentRef.nullable(),
    name: z.string().nullable().openapi({
      description: "The MCP server or secret the card names",
    }),
    count: z.number().int().nullable(),
    at: z.string().datetime().nullable().openapi({
      description: "When the license expires or expired",
    }),
    deploy: z
      .object({
        commit: z.string().nullable(),
        branch: z.string().nullable(),
        by: z.string().nullable().openapi({ description: "Who deployed it" }),
        at: z.string().datetime(),
        log: z.array(z.string()).openapi({
          description:
            "The last lines of its push build's log, if one built it",
        }),
      })
      .nullable()
      .openapi({ description: "The failed deployment, on fix-failed-deploy" }),
  })
  .openapi("HomeCard");

const DeploymentStatus = z.enum(["ready", "waiting", "failed", "building"]);

const Home = z
  .object({
    roles: z.object({
      owner: z.boolean(),
      admin: z.boolean(),
      developer: z
        .boolean()
        .openapi({ description: "In the Developers group" }),
      operator: z.boolean().openapi({
        description: "In a group with operator access to an agent",
      }),
      viewer: z.boolean().openapi({
        description: "In a group with viewer access to an agent",
      }),
    }),
    cards: z.array(Card).openapi({
      description: "Broken first, then first-time setup",
    }),
    dismissed: z.array(z.enum(SETUP_CARDS)).openapi({
      description: "First-time cards the person dismissed here",
    }),
    agents: z
      .object({
        total: z.number().int(),
        items: z.array(
          z.object({
            slug: z.string(),
            status: DeploymentStatus.openapi({
              description: "The newest deployment's status",
            }),
            live: z.boolean().openapi({
              description: "A production deployment serves cases",
            }),
            hours: z.array(z.number().int()).openapi({
              description:
                "Cases started in each of the last 24 hours; empty with omit=synced",
            }),
          }),
        ),
      })
      .nullable()
      .openapi({ description: "Developers, Owners and Admins" }),
    cases: z
      .object({
        items: z.array(
          z.object({
            id: z.string(),
            agent: AgentRef,
            title: z.string().nullable(),
            status: z.string(),
            updatedAt: z.string().datetime(),
          }),
        ),
      })
      .nullable()
      .openapi({
        description:
          "The newest production cases, for anyone who can see an agent's cases; null with omit=synced",
      }),
    deployed: z.boolean().openapi({
      description: "A production deployment of some agent serves cases",
    }),
    deploys: z.number().int().nullable().openapi({
      description:
        "Deployments in the last 24 hours, as today.deploys; Developers, Owners and Admins",
    }),
    groups: z
      .array(z.object({ id: z.string(), slug: z.string(), name: z.string() }))
      .optional()
      .openapi({
        description:
          "The organization's groups by name, which name the groups inbox items wait on; only with omit=synced",
      }),
    today: z
      .object({
        running: z.number().int(),
        waiting: z.number().int(),
        done: z.number().int().openapi({ description: "In the last 24 hours" }),
        failed: z
          .number()
          .int()
          .openapi({ description: "In the last 24 hours" }),
        deploys: z.number().int().nullable().openapi({
          description:
            "Deployments in the last 24 hours; Developers, Owners and Admins",
        }),
      })
      .nullable()
      .openapi({
        description:
          "Case counts across the agents the person can see; null with omit=synced",
      }),
    activity: z
      .object({
        since: z.string().datetime(),
        hours: z.array(
          z.object({
            started: z.number().int(),
            done: z.number().int(),
            failed: z.number().int(),
          }),
        ),
      })
      .nullable()
      .openapi({
        description:
          "Cases started, completed and failed in each of the last 24 hours; Developers, Owners and Admins; null with omit=synced",
      }),
    members: z
      .object({
        count: z.number().int(),
        groups: z.number().int(),
        seats: z.object({
          used: z.number().int(),
          limit: z.number().int().nullable(),
        }),
        sso: z
          .boolean()
          .openapi({ description: "The plan includes single sign-on" }),
        people: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            image: z.string().nullable(),
          }),
        ),
      })
      .nullable()
      .openapi({ description: "Owners and Admins" }),
    setup: z
      .object({
        active: z.boolean().openapi({
          description:
            "Show first-run setup: no agent is live or the organization is new, and the person hasn't closed it",
        }),
        agent: AgentRef.nullable().openapi({
          description: "The first agent to serve production",
        }),
        firstCase: z.object({ id: z.string() }).nullable().openapi({
          description:
            "That agent's first production case; null with omit=synced",
        }),
        invited: z.number().int().openapi({
          description: "Invitations ever sent; Owners and Admins, else 0",
        }),
        group: z.string().nullable().openapi({
          description: "The first group's name; Owners and Admins",
        }),
        sso: z.string().nullable().openapi({
          description: "The single sign-on provider's name; Owners and Admins",
        }),
        steps: z.array(z.enum(SETUP_STEPS)).openapi({
          description:
            "The person's setup steps in order: Owners and Admins deploy, invite, payment (Owners on a paid self-serve plan), group and sso (plans with single sign-on); Developers cli, deploy and case",
        }),
        cli: z.string().nullable().openapi({
          description:
            "The person's email once they have signed in with preprocess login",
        }),
      })
      .nullable()
      .openapi({
        description:
          "First-run setup's progress; Developers, Owners and Admins",
      }),
  })
  .openapi("Home");

type HomeCard = z.infer<typeof Card>;

const card = (
  name: SetupCard | BrokenCard,
  fields: Partial<
    Pick<HomeCard, "agent" | "name" | "count" | "at" | "deploy">
  > = {},
  key?: string,
): HomeCard => ({
  id: key ? `${name}:${key}` : name,
  card: name,
  kind: (SETUP_CARDS as readonly string[]).includes(name) ? "setup" : "broken",
  agent: null,
  name: null,
  count: null,
  at: null,
  deploy: null,
  ...fields,
});

const person = (caller: Caller) => {
  if (caller.type !== "person")
    throw new HTTPException(403, {
      message: "Home belongs to a person, not an API key.",
    });
  return caller.userId;
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Each live agent's newest deployment, and whether one serves production.
const latestDeployments = (tx: Tx) =>
  tx
    .selectDistinctOn([deployments.agentId], {
      id: deployments.id,
      agentId: deployments.agentId,
      slug: agents.slug,
      status: deployments.status,
      gitCommit: deployments.gitCommit,
      gitBranch: deployments.gitBranch,
      createdBy: deployments.createdBy,
      waitingFor: deployments.waitingFor,
      createdAt: deployments.createdAt,
      live: sql<boolean>`exists (select 1 from deployments served where served.agent_id = ${deployments.agentId} and served.promoted_at is not null)`,
    })
    .from(deployments)
    .innerJoin(agents, eq(agents.id, deployments.agentId))
    .where(isNull(agents.archivedAt))
    .orderBy(deployments.agentId, desc(deployments.createdAt));

// Agents whose suite's newest completed run failed more cases than the run
// before it.
const regressedAgents = async (tx: Tx) => {
  const ranked = tx
    .select({
      suiteId: evalRuns.suiteId,
      deploymentId: evalRuns.deploymentId,
      failed: evalRuns.failed,
      rank: sql<number>`row_number() over (partition by ${evalRuns.suiteId} order by ${evalRuns.createdAt} desc)`.as(
        "rank",
      ),
    })
    .from(evalRuns)
    .where(eq(evalRuns.status, "completed"))
    .as("ranked");
  const rows = await tx
    .select({
      suiteId: ranked.suiteId,
      deploymentId: ranked.deploymentId,
      failed: ranked.failed,
      rank: ranked.rank,
    })
    .from(ranked)
    .where(sql`${ranked.rank} <= 2`)
    .orderBy(ranked.suiteId, ranked.rank);
  const regressed = rows.flatMap((newer, i) => {
    const older = rows[i + 1];
    return Number(newer.rank) === 1 &&
      older?.suiteId === newer.suiteId &&
      newer.failed > older.failed
      ? [newer.deploymentId]
      : [];
  });
  if (!regressed.length) return [];
  return tx
    .selectDistinct({ id: agents.id, slug: agents.slug })
    .from(deployments)
    .innerJoin(agents, eq(agents.id, deployments.agentId))
    .where(and(inArray(deployments.id, regressed), isNull(agents.archivedAt)))
    .orderBy(asc(agents.slug));
};

// With `synced`, the cards the app works out from live sync rows are left
// out: review-failed-cases here, deploy-first-agent in managerCards.
const developerCards = async (
  tx: Tx,
  userId: string,
  now: Date,
  synced: boolean,
) => {
  const latest = await latestDeployments(tx);
  const reauth = await tx
    .select({ slug: mcpServers.slug })
    .from(mcpConnections)
    .innerJoin(mcpServers, eq(mcpServers.id, mcpConnections.serverId))
    .where(inArray(mcpConnections.status, ["needs_reauth", "revoked"]))
    .orderBy(asc(mcpServers.slug));
  const [failed] = synced
    ? []
    : await tx
        .select({ n: count() })
        .from(cases)
        .where(
          and(
            eq(cases.status, "failed"),
            gte(cases.updatedAt, new Date(now.getTime() - DAY)),
          ),
        );
  const regressed = await regressedAgents(tx);
  const sources = await tx
    .selectDistinct({ source: deployments.source })
    .from(deployments)
    .where(eq(deployments.createdBy, userId));
  const [ranCase] = await tx
    .select({ id: cases.id })
    .from(cases)
    .where(eq(cases.createdBy, userId))
    .limit(1);
  const [server] = await tx
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .limit(1);
  const [link] = await tx
    .select({ id: githubLinks.id })
    .from(githubLinks)
    .limit(1);

  const failedDeploys = latest.filter((d) => d.status === "failed");
  const ids = failedDeploys.map((d) => d.id);
  const authors = ids.length
    ? await tx
        .selectDistinct({ id: user.id, name: user.name })
        .from(user)
        .where(
          inArray(
            user.id,
            failedDeploys.map((d) => d.createdBy),
          ),
        )
    : [];
  const logs = ids.length
    ? await tx
        .select({
          deploymentId: githubBuilds.deploymentId,
          log: githubBuilds.log,
        })
        .from(githubBuilds)
        .where(inArray(githubBuilds.deploymentId, ids))
    : [];
  const broken = [
    ...failedDeploys.map((d) =>
      card(
        "fix-failed-deploy",
        {
          agent: { id: d.agentId, slug: d.slug },
          deploy: {
            commit: d.gitCommit,
            branch: d.gitBranch,
            by: authors.find((a) => a.id === d.createdBy)?.name ?? null,
            at: d.createdAt.toISOString(),
            log: (logs.find((l) => l.deploymentId === d.id)?.log ?? "")
              .split("\n")
              .map((line) => line.trimEnd())
              .filter(Boolean)
              .slice(-3),
          },
        },
        d.agentId,
      ),
    ),
    ...reauth.map((s) => card("reconnect-mcp", { name: s.slug }, s.slug)),
    ...latest.flatMap((d) => {
      const secret =
        d.status === "waiting" ? d.waitingFor.secrets?.[0] : undefined;
      return secret
        ? [
            card(
              "add-missing-secret",
              { agent: { id: d.agentId, slug: d.slug }, name: secret },
              `${d.agentId}:${secret}`,
            ),
          ]
        : [];
    }),
    ...(failed?.n ? [card("review-failed-cases", { count: failed.n })] : []),
    ...regressed.map((a) => card("review-eval-regression", { agent: a }, a.id)),
  ];
  const setup: SetupCard[] = [];
  if (!sources.some((s) => s.source === "cli")) setup.push("install-cli");
  if (!sources.length) setup.push("deploy-template");
  if (!ranCase) setup.push("run-test-case");
  if (!server) setup.push("connect-mcp");
  if (!link) setup.push("link-repository");
  return { broken, setup };
};

const managerCards = async (
  env: Env,
  tx: Tx,
  org: string,
  plan: Plan,
  now: Date,
  synced: boolean,
) => {
  const [agent] = synced
    ? [{ id: "" }]
    : await tx
        .select({ id: agents.id })
        .from(agents)
        .where(isNull(agents.archivedAt))
        .limit(1);
  const [members] = await tx
    .select({ n: count() })
    .from(member)
    .where(eq(member.organizationId, org));
  const [pending] = await tx
    .select({ n: count() })
    .from(invitation)
    .where(
      and(
        eq(invitation.organizationId, org),
        eq(invitation.status, "pending"),
        gt(invitation.expiresAt, now),
      ),
    );
  const [group] = await tx
    .select({ id: groups.id })
    .from(groups)
    .where(eq(groups.isDevelopers, false))
    .limit(1);
  const [sso] = await tx
    .select({ id: ssoProvider.id })
    .from(ssoProvider)
    .where(eq(ssoProvider.organizationId, org))
    .limit(1);
  const [removed] = await tx
    .select({ n: count() })
    .from(groups)
    .where(isNotNull(groups.syncedRemovedAt));

  const license = runMode(env).kind === "cloud" ? null : plan.license;
  const expiresAt =
    license && "license" in license ? license.license.expiresAt : null;
  const renew =
    expiresAt && expiresAt.getTime() - now.getTime() < 30 * DAY
      ? expiresAt
      : null;

  const broken = [
    ...(removed?.n ? [card("fix-directory-sync", { count: removed.n })] : []),
    ...(renew ? [card("renew-license", { at: renew.toISOString() })] : []),
    ...(pending?.n ? [card("review-invitations", { count: pending.n })] : []),
  ];
  const setup: SetupCard[] = [];
  if (!agent) setup.push("deploy-first-agent");
  if ((members?.n ?? 0) <= 1 && !pending?.n) setup.push("invite-team");
  if (!group) setup.push("create-group");
  if (plan.has("sso") && !sso) setup.push("set-up-sso");
  return { broken, setup };
};

// Started (by creation), done and failed (by when they finished) in each of
// the last 24 hours, oldest first.
const activityHours = async (tx: Tx, since: Date) => {
  const rows = await tx
    .select({
      createdAt: cases.createdAt,
      finishedAt:
        sql<Date>`coalesce(${cases.completedAt}, ${cases.updatedAt})`.mapWith(
          (value: string | Date) => new Date(value),
        ),
      status: cases.status,
    })
    .from(cases)
    .where(
      or(
        gte(cases.createdAt, since),
        and(
          inArray(cases.status, ["completed", "failed"]),
          gte(cases.updatedAt, since),
        ),
      ),
    );
  const hours = Array.from({ length: 24 }, () => ({
    started: 0,
    done: 0,
    failed: 0,
  }));
  const slot = (at: Date) =>
    hours[Math.min(23, Math.floor((at.getTime() - since.getTime()) / HOUR))];
  for (const row of rows) {
    if (row.createdAt >= since) slot(row.createdAt)!.started += 1;
    if (row.finishedAt < since) continue;
    if (row.status === "completed") slot(row.finishedAt)!.done += 1;
    if (row.status === "failed") slot(row.finishedAt)!.failed += 1;
  }
  return hours;
};

export const homeRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>()
  .openapi(
    createRoute({
      method: "get",
      path: "/home",
      tags: ["Home"],
      summary: "The signed-in person's home page",
      request: {
        params: OrgParam,
        query: z.object({
          omit: z.enum(["synced"]).optional().openapi({
            description:
              "synced: leave out what a client holding the organization's live sync rows works out itself (cases, today, activity, agents' hours, and the review-failed-cases and deploy-first-agent cards)",
          }),
        }),
      },
      responses: {
        200: {
          content: { "application/json": { schema: Home } },
          description: "Roles, cards and page previews",
        },
        403: { description: "Called with an API key" },
      },
    }),
    async (c) => {
      const userId = person(c.var.caller);
      const org = c.var.org;
      const synced = c.req.valid("query").omit === "synced";
      const now = new Date();
      const since = new Date(now.getTime() - DAY);
      const manager =
        c.var.caller.role === "owner" || c.var.caller.role === "admin";
      const plan = manager ? await getPlan(c.env, org) : null;
      // The Owner adds a card on Free and Team, once the plan has started or
      // billing holds for the organization; the app shows it from /billing.
      const billed =
        c.var.caller.role === "owner" ? await cloudPlan(c.env, org) : null;
      const paying =
        !!billed &&
        (billed.name === "free" || billed.name === "team") &&
        (billed.started || planRequired(c.env, org, billed.started));

      // preprocess login's sessions are outside the organization's rows.
      const cliLogin = withoutOrgRead(c.env, "home cli sign-in", (tx) =>
        tx
          .select({ email: user.email })
          .from(session)
          .innerJoin(user, eq(user.id, session.userId))
          .where(
            and(eq(session.userId, userId), eq(session.signInMethod, "cli")),
          )
          .limit(1),
      );
      const home = await withOrg(c.env, org, async (tx) => {
        const grants = await tx
          .select({
            isDevelopers: groups.isDevelopers,
            access: agentGrants.access,
          })
          .from(groupMembers)
          .innerJoin(groups, eq(groups.id, groupMembers.groupId))
          .leftJoin(agentGrants, eq(agentGrants.groupId, groups.id))
          .where(eq(groupMembers.userId, userId));
        const roles = {
          owner: c.var.caller.role === "owner",
          admin: c.var.caller.role === "admin",
          developer: grants.some((g) => g.isDevelopers),
          operator: grants.some((g) => g.access === "operator"),
          viewer: grants.some((g) => g.access === "viewer"),
        };
        const builds = roles.developer || manager;

        const managing = plan
          ? await managerCards(c.env, tx, org, plan, now, synced)
          : null;
        const developing = roles.developer
          ? await developerCards(tx, userId, now, synced)
          : null;
        const [worked] = roles.operator
          ? await tx
              .select({ month: seatActivity.month })
              .from(seatActivity)
              .where(
                and(
                  eq(seatActivity.userId, userId),
                  eq(seatActivity.role, "operator"),
                ),
              )
              .limit(1)
          : [];
        const dismissed = await tx
          .select({ card: homeDismissals.card })
          .from(homeDismissals)
          .where(eq(homeDismissals.userId, userId));
        const gone = new Set(dismissed.map((d) => d.card));
        const known = dismissed
          .map((d) => d.card)
          .filter((name): name is SetupCard =>
            (SETUP_CARDS as readonly string[]).includes(name),
          );
        const setup = [
          ...new Set([
            ...(managing?.setup ?? []),
            ...(developing?.setup ?? []),
            ...(roles.operator && !worked
              ? (["open-first-case"] as const)
              : []),
          ]),
        ].filter((name) => !gone.has(name));

        const visible = synced ? [] : await visibleAgents(tx, c.var.caller);
        const recent =
          !synced && (visible === null || visible.length)
            ? await tx
                .select({
                  id: cases.id,
                  agentId: cases.agentId,
                  slug: agents.slug,
                  title: cases.title,
                  status: cases.status,
                  updatedAt: cases.updatedAt,
                })
                .from(cases)
                .innerJoin(agents, eq(agents.id, cases.agentId))
                .innerJoin(deployments, eq(deployments.id, cases.deploymentId))
                .where(
                  and(
                    eq(deployments.environment, "production"),
                    visible ? inArray(cases.agentId, visible) : undefined,
                  ),
                )
                .orderBy(desc(cases.updatedAt))
                .limit(5)
            : null;
        const seen = visible ? inArray(cases.agentId, visible) : undefined;
        const tally = (where: ReturnType<typeof and>) =>
          tx
            .select({ n: count() })
            .from(cases)
            .where(and(seen, where))
            .then((rows) => rows[0]?.n ?? 0);
        const deploys = builds
          ? ((
              await tx
                .select({ n: count() })
                .from(deployments)
                .where(gte(deployments.createdAt, since))
            )[0]?.n ?? 0)
          : null;
        const today = recent && {
          running: await tally(eq(cases.status, "running")),
          waiting: await tally(eq(cases.status, "waiting")),
          done: await tally(
            and(eq(cases.status, "completed"), gte(cases.updatedAt, since)),
          ),
          failed: await tally(
            and(eq(cases.status, "failed"), gte(cases.updatedAt, since)),
          ),
          deploys,
        };
        const [served] = await tx
          .select({ id: deployments.id })
          .from(deployments)
          .innerJoin(agents, eq(agents.id, deployments.agentId))
          .where(
            and(isNotNull(deployments.promotedAt), isNull(agents.archivedAt)),
          )
          .limit(1);

        const latest = builds ? await latestDeployments(tx) : [];
        const shown = [...latest]
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, 4);
        const started =
          shown.length && !synced
            ? await tx
                .select({ agentId: cases.agentId, createdAt: cases.createdAt })
                .from(cases)
                .where(
                  and(
                    inArray(
                      cases.agentId,
                      shown.map((d) => d.agentId),
                    ),
                    gte(cases.createdAt, since),
                  ),
                )
            : [];
        const hoursOf = (agentId: string) => {
          const hours = Array.from({ length: 24 }, () => 0);
          for (const row of started)
            if (row.agentId === agentId)
              hours[
                Math.min(
                  23,
                  Math.floor(
                    (row.createdAt.getTime() - since.getTime()) / HOUR,
                  ),
                )
              ]! += 1;
          return hours;
        };
        const members = manager
          ? {
              count:
                (
                  await tx
                    .select({ n: count() })
                    .from(member)
                    .where(eq(member.organizationId, org))
                )[0]?.n ?? 0,
              groups:
                (
                  await tx
                    .select({ n: count() })
                    .from(groups)
                    .where(eq(groups.isDevelopers, false))
                )[0]?.n ?? 0,
              seats: {
                used: await countSeats(tx),
                limit: plan?.limits.seats ?? null,
              },
              sso: plan?.has("sso") ?? false,
              people: await tx
                .select({ id: user.id, name: user.name, image: user.image })
                .from(member)
                .innerJoin(user, eq(user.id, member.userId))
                .where(eq(member.organizationId, org))
                .orderBy(asc(member.createdAt))
                .limit(5),
            }
          : null;

        const first = async <T>(rows: Promise<T[]>) => (await rows)[0] ?? null;
        const firstAgent = builds
          ? await first(
              tx
                .select({ id: agents.id, slug: agents.slug })
                .from(deployments)
                .innerJoin(agents, eq(agents.id, deployments.agentId))
                .where(
                  and(
                    isNotNull(deployments.promotedAt),
                    isNull(agents.archivedAt),
                  ),
                )
                .orderBy(asc(deployments.promotedAt))
                .limit(1),
            )
          : null;
        const progress = builds
          ? {
              active:
                !gone.has(SETUP_DONE) &&
                (!served ||
                  ((
                    await first(
                      tx
                        .select({ createdAt: organization.createdAt })
                        .from(organization)
                        .where(eq(organization.id, org)),
                    )
                  )?.createdAt.getTime() ?? 0) >
                    now.getTime() - NEW_ORG),
              agent: firstAgent,
              firstCase:
                firstAgent && !synced
                  ? await first(
                      tx
                        .select({ id: cases.id })
                        .from(cases)
                        .innerJoin(
                          deployments,
                          eq(deployments.id, cases.deploymentId),
                        )
                        .where(
                          and(
                            eq(cases.agentId, firstAgent.id),
                            eq(deployments.environment, "production"),
                          ),
                        )
                        .orderBy(asc(cases.createdAt))
                        .limit(1),
                    )
                  : null,
              invited: manager
                ? ((
                    await first(
                      tx
                        .select({ n: count() })
                        .from(invitation)
                        .where(eq(invitation.organizationId, org)),
                    )
                  )?.n ?? 0)
                : 0,
              group: manager
                ? ((
                    await first(
                      tx
                        .select({ name: groups.name })
                        .from(groups)
                        .where(eq(groups.isDevelopers, false))
                        .orderBy(asc(groups.createdAt))
                        .limit(1),
                    )
                  )?.name ?? null)
                : null,
              sso: manager
                ? await first(
                    tx
                      .select({ issuer: ssoProvider.issuer })
                      .from(ssoProvider)
                      .where(eq(ssoProvider.organizationId, org))
                      .limit(1),
                  ).then((row) => (row ? ssoName(row.issuer) : null))
                : null,
              steps: manager
                ? ([
                    "deploy",
                    "invite",
                    ...(paying ? (["payment"] as const) : []),
                    "group",
                    ...(plan?.has("sso") ? (["sso"] as const) : []),
                  ] as const)
                : (["cli", "deploy", "case"] as const),
            }
          : null;

        return {
          roles,
          setup: progress,
          cards: [
            ...(managing?.broken ?? []),
            ...(developing?.broken ?? []),
            ...setup.map((name) => card(name)),
          ],
          dismissed: known,
          agents: builds
            ? {
                total: latest.length,
                items: shown.map((d) => ({
                  slug: d.slug,
                  status: d.status,
                  live: d.live,
                  hours: synced ? [] : hoursOf(d.agentId),
                })),
              }
            : null,
          cases: recent && {
            items: recent.map((r) => ({
              id: r.id,
              agent: { id: r.agentId, slug: r.slug },
              title: r.title,
              status: r.status,
              updatedAt: r.updatedAt.toISOString(),
            })),
          },
          deployed: Boolean(served),
          deploys,
          today,
          activity:
            builds && !synced
              ? {
                  since: since.toISOString(),
                  hours: await activityHours(tx, since),
                }
              : null,
          members,
          groups: synced
            ? await tx
                .select({ id: groups.id, slug: groups.slug, name: groups.name })
                .from(groups)
                .orderBy(asc(groups.name))
            : undefined,
        };
      });
      const [signedIn] = await cliLogin;
      return c.json(
        {
          ...home,
          setup: home.setup && { ...home.setup, cli: signedIn?.email ?? null },
        },
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/home/dismissed/{card}",
      tags: ["Home"],
      summary: "Dismiss a first-time home card for the signed-in person",
      request: {
        params: OrgParam.extend({
          card: z.enum([...SETUP_CARDS, SETUP_DONE]),
        }),
      },
      responses: {
        204: { description: "Dismissed; dismissing again changes nothing" },
        403: { description: "Called with an API key" },
      },
    }),
    async (c) => {
      const userId = person(c.var.caller);
      const { card: name } = c.req.valid("param");
      await withOrg(c.env, c.var.org, (tx) =>
        tx
          .insert(homeDismissals)
          .values({ organizationId: c.var.org, userId, card: name })
          .onConflictDoNothing(),
      );
      return c.body(null, 204);
    },
  );
