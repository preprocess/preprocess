// Change notices (docs/design/11-live-sync.md, Change notices): which kinds
// a successful write through /v1/orgs/{org}/* announces, and who may hear
// each kind. A notice carries no data, only that something a page shows
// changed; the page refetches it through the API, which applies its own
// access rules. Postgres stays the source of truth.

import { withOrg, type OrgId, type Tx } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import { cases } from "@preprocess/db/schema/cases";
import { evalRuns, evalSuites } from "@preprocess/db/schema/evals";
import { guardrailRequests } from "@preprocess/db/schema/guardrails";
import {
  AGENT_AREAS,
  SETTINGS_AREAS,
  type AgentArea,
  type ChangeKind,
  type SettingsArea,
} from "@preprocess/sync/protocol";
import { eq, or } from "drizzle-orm";

import type { OrgRole } from "../caller.ts";
import type { Env } from "../env.ts";

// The least role that may open each settings page (the app's settings nav
// and the API's own checks). A page that isn't listed hears nothing.
const SETTINGS_AUDIENCE: Record<SettingsArea, OrgRole> = {
  organization: "member",
  members: "member",
  groups: "member",
  defaults: "member",
  guardrails: "member",
  network: "member",
  sandboxes: "member",
  models: "member",
  secrets: "admin",
  "api-keys": "admin",
  webhooks: "admin",
  integrations: "admin",
  github: "admin",
  opentelemetry: "admin",
  "audit-logs": "admin",
  sso: "admin",
  "directory-sync": "admin",
  retention: "admin",
  license: "admin",
  billing: "owner",
};

const RANK: Record<OrgRole, number> = { member: 0, admin: 1, owner: 2 };

/**
 * Whether a connection may hear a notice: agent kinds by the agents whose
 * cases it may see (null: every agent), settings kinds by role. Anything
 * else, or an unknown role, hears nothing.
 */
export const mayHear = (
  kind: string,
  agents: readonly string[] | null,
  role: OrgRole | undefined,
): kind is ChangeKind => {
  if (kind === "directory") return true;
  const at = kind.indexOf(":");
  if (at < 0) return false;
  const area = kind.slice(0, at);
  const rest = kind.slice(at + 1);
  if ((AGENT_AREAS as readonly string[]).includes(area))
    return rest !== "" && (agents === null || agents.includes(rest));
  if (area !== "settings") return false;
  if (!(SETTINGS_AREAS as readonly string[]).includes(rest)) return false;
  return (
    role !== undefined &&
    RANK[role] >= RANK[SETTINGS_AUDIENCE[rest as SettingsArea]]
  );
};

type Params = (name: string) => string | undefined;
type Owner = "agent" | "suite" | "run" | "case" | "guardrail-request";

// What a write to each route template (after /v1/orgs/:org) changes:
// settings pages, and agent areas with the path parameter that names the
// agent. Case writes announce `cases:<agent>` so an open case room rereads
// its work; other writes not listed (inbox, previews) announce nothing here,
// and cases, agents and inbox items reach tabs as synced rows.
const WRITES: Record<
  string,
  { settings?: SettingsArea[]; agent?: [Owner, ...AgentArea[]] }
> = {
  // A deploy may start the agent's run-on-push evals.
  "/agents/:agent/deployments": {
    agent: ["agent", "deployments", "agents", "evaluations"],
  },
  "/agents/:agent/deployments/:deployment/promote": {
    agent: ["agent", "deployments", "agents"],
  },
  "/agents/:agent/archive": { agent: ["agent", "agents"] },
  "/agents/:agent/settings/:key": { agent: ["agent", "agents"] },
  "/agents/:agent/network": { agent: ["agent", "agents"] },
  "/agents/:agent/github": { agent: ["agent", "agents", "deployments"] },
  "/agents/:agent/grants/:group": {
    settings: ["groups"],
    agent: ["agent", "agents"],
  },
  "/agents/:agent/schedules/:name/pause": { agent: ["agent", "agents"] },
  "/agents/:agent/schedules/:name/resume": { agent: ["agent", "agents"] },
  "/agents/:agent/datasets": { agent: ["agent", "training"] },
  "/agents/:agent/datasets/:dataset": { agent: ["agent", "training"] },
  "/agents/:agent/retrain": { agent: ["agent", "training"] },
  "/agents/:agent/eval-suites": { agent: ["agent", "evaluations"] },
  "/eval-suites/:suite": { agent: ["suite", "evaluations"] },
  "/eval-suites/:suite/cases": { agent: ["suite", "evaluations"] },
  "/eval-suites/:suite/runs": { agent: ["suite", "evaluations"] },
  "/agents/:agent/memories/:memory": { agent: ["agent", "memories"] },
  "/cases/:id/memories/:memory/accept": {
    agent: ["case", "cases", "memories"],
  },
  "/cases/:id/memories/:memory/dismiss": {
    agent: ["case", "cases", "memories"],
  },
  // Corrections feed the agent's capture and datasets.
  "/cases/:id/answers": { agent: ["case", "cases", "training"] },
  "/cases/:id/answers/confirm": { agent: ["case", "cases", "training"] },
  "/cases/:id/answers/accept": { agent: ["case", "cases", "training"] },
  "/cases/:id/complete": { agent: ["case", "cases", "training"] },
  "/cases/:id/messages": { agent: ["case", "cases"] },
  "/cases/:id/rerun": { agent: ["case", "cases"] },
  "/cases/:id/cancel": { agent: ["case", "cases"] },
  "/cases/:id/files": { agent: ["case", "cases"] },
  "/cases/:id/approvals/:approval/approve": { agent: ["case", "cases"] },
  "/cases/:id/approvals/:approval/reject": { agent: ["case", "cases"] },
  "/groups": { settings: ["groups"] },
  "/groups/:group": { settings: ["groups"] },
  "/groups/:group/members/:user": { settings: ["groups", "members"] },
  "/defaults": { settings: ["defaults"] },
  "/guardrails/sandbox-size": { settings: ["guardrails", "sandboxes"] },
  "/guardrails/allowed-models": { settings: ["guardrails", "models"] },
  "/guardrails/network": { settings: ["guardrails", "network"] },
  "/guardrail-requests": {
    settings: ["guardrails"],
    agent: ["agent", "deployments"],
  },
  "/guardrail-requests/:id/approve": {
    settings: ["guardrails"],
    agent: ["guardrail-request", "deployments"],
  },
  "/guardrail-requests/:id/reject": {
    settings: ["guardrails"],
    agent: ["guardrail-request", "deployments"],
  },
  "/models/endpoints": { settings: ["models"] },
  "/models/endpoints/:id": { settings: ["models"] },
  "/models/endpoints/:id/test": { settings: ["models"] },
  "/secrets/:name": { settings: ["secrets"] },
  "/secrets/:name/agents/:agent": {
    settings: ["secrets"],
    agent: ["agent", "agents"],
  },
  "/webhooks": { settings: ["webhooks"] },
  "/webhooks/:id": { settings: ["webhooks"] },
  "/webhooks/:id/rotate-secret": { settings: ["webhooks"] },
  "/webhooks/:id/deliveries/:msgId/redeliver": { settings: ["webhooks"] },
  "/mcp-servers/:server": { settings: ["integrations"] },
  "/mcp-servers/:server/connect": { settings: ["integrations"] },
  "/mcp-servers/:server/connection": { settings: ["integrations"] },
  "/mcp-servers/:server/connection/refresh": { settings: ["integrations"] },
  "/mcp-servers/:server/agents/:agent": {
    settings: ["integrations"],
    agent: ["agent", "agents"],
  },
  "/github/install": { settings: ["github", "integrations"] },
  "/settings/otel": { settings: ["opentelemetry"] },
  "/sso": { settings: ["sso"] },
  "/sso/sign-in": { settings: ["sso"] },
  "/sso/verify-domain": { settings: ["sso"] },
  "/sso/domains": { settings: ["sso"] },
  "/sso/domains/:domain": { settings: ["sso"] },
  "/sso/domains/:domain/check": { settings: ["sso"] },
  "/scim/tokens": { settings: ["directory-sync"] },
  "/scim/tokens/regenerate": { settings: ["directory-sync"] },
  "/scim/tokens/:prefix": { settings: ["directory-sync"] },
  "/audit-events/verify": { settings: ["audit-logs"] },
  "/retention": { settings: ["retention"] },
  "/license": { settings: ["license"] },
  "/spending/limit": { settings: ["billing", "guardrails"] },
  "/billing/plan": { settings: ["billing"] },
  "/billing/plan/change": { settings: ["billing"] },
  "/billing/roles/restore": { settings: ["billing", "members"] },
  "/billing/credits": { settings: ["billing"] },
  "/billing/auto-reload": { settings: ["billing"] },
  "/billing/auto-reload/retry": { settings: ["billing"] },
};

// The agent a path parameter names. A slug or id for agents; the owning
// row's agent otherwise. Archived agents still resolve.
const agentOf = async (
  tx: Tx,
  owner: Owner,
  value: string,
): Promise<string | null> => {
  const one = async (rows: Promise<{ agentId: string | null }[]>) =>
    (await rows)[0]?.agentId ?? null;
  switch (owner) {
    case "agent":
      return one(
        tx
          .select({ agentId: agents.id })
          .from(agents)
          .where(or(eq(agents.id, value), eq(agents.slug, value))),
      );
    case "suite":
      return one(
        tx
          .select({ agentId: evalSuites.agentId })
          .from(evalSuites)
          .where(eq(evalSuites.id, value)),
      );
    case "run":
      return one(
        tx
          .select({ agentId: evalSuites.agentId })
          .from(evalRuns)
          .innerJoin(evalSuites, eq(evalSuites.id, evalRuns.suiteId))
          .where(eq(evalRuns.id, value)),
      );
    case "case":
      return one(
        tx
          .select({ agentId: cases.agentId })
          .from(cases)
          .where(eq(cases.id, value)),
      );
    case "guardrail-request":
      return one(
        tx
          .select({ agentId: guardrailRequests.agentId })
          .from(guardrailRequests)
          .where(eq(guardrailRequests.id, value)),
      );
  }
};

const PARAM: Record<Owner, string> = {
  agent: "agent",
  suite: "suite",
  run: "run",
  case: "id",
  "guardrail-request": "id",
};

/**
 * The kinds a successful write to `template` (Hono's route path, such as
 * /v1/orgs/:org/agents/:agent/deployments) announces. `body` is the request
 * body for routes whose agent is in it (a new guardrail request), and
 * deletedFrom the agent of a row the write deleted.
 */
export const writeNotices = async (
  env: Env,
  org: OrgId,
  template: string,
  params: Params,
  body: () => Promise<unknown>,
  deletedFrom?: string,
): Promise<ChangeKind[]> => {
  const rule = WRITES[template.replace(/^.*\/orgs\/:org/, "")];
  if (!rule) return [];
  const kinds: ChangeKind[] = (rule.settings ?? []).map(
    (area) => `settings:${area}` as const,
  );
  if (rule.agent) {
    const [owner, ...areas] = rule.agent;
    const value =
      params(PARAM[owner]) ??
      (owner === "agent" ? agentInBody(await body()) : undefined);
    const agent =
      (value
        ? await withOrg(env, org, (tx) => agentOf(tx, owner, value))
        : null) ?? deletedFrom;
    if (agent) for (const area of areas) kinds.push(`${area}:${agent}`);
  }
  return kinds;
};

const agentInBody = (body: unknown) =>
  typeof body === "object" &&
  body !== null &&
  "agent" in body &&
  typeof body.agent === "string"
    ? body.agent
    : undefined;
