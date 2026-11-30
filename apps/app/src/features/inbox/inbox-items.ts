import type { SyncInboxItem } from "@preprocess/sync/protocol";

import type { InboxDetail, InboxItem } from "./notification";

/**
 * An inbox item as the API returns it (GET /v1/orgs/{org}/inbox), and as the
 * live inbox rebuilds it from synced rows, mapped onto the item the inbox UI
 * renders. Item ids are the API's item keys, which read marks take as they
 * are. Kept apart from inbox-api.ts so the first load doesn't carry it.
 */

type ApiCase = {
  id: string;
  agent: { id: string; slug: string };
  title: string | null;
  status: string;
};

type ApiGuardrailChange =
  | { kind: "network"; hosts: string[] }
  | { kind: "secret"; secret: string }
  | { kind: "mcp"; server: string }
  | { kind: "spending_limit"; limitUsd: number | null };

export type ApiInboxItem = {
  key: string;
  kind:
    | "waiting"
    | "mention"
    | "assigned"
    | "approval"
    | "guardrail"
    | "memory"
    | "review";
  at: string;
  read: boolean;
  case: ApiCase | null;
  group: { id: string; slug: string; name: string } | null;
  message: string | null;
  approval?: {
    id: string;
    level: "tool" | "field" | "completion";
    target: string;
    payload: unknown;
    reason: string | null;
  } | null;
  guardrail?: {
    id: string;
    agent: { id: string; slug: string } | null;
    change: ApiGuardrailChange;
    reason: string | null;
    requestedBy: { type: string; id: string };
  } | null;
  review?: { fields: string[] } | null;
};

function caseLabel(item: ApiCase) {
  return item.title ?? "Untitled case";
}

function approvalSummary(
  approval: NonNullable<ApiInboxItem["approval"]>,
): string {
  switch (approval.level) {
    case "tool":
      return `Approve the ${approval.target} tool call`;
    case "field":
      return `Approve the value of ${approval.target}`;
    case "completion":
      return "Approve the finished case";
  }
}

function guardrailSummary(
  change: ApiGuardrailChange,
  agent: string | null,
): string {
  const scope = agent ?? "every agent";
  switch (change.kind) {
    case "network":
      return `Let ${scope} reach ${change.hosts.join(", ")}`;
    case "secret":
      return `Give ${scope} the ${change.secret} secret`;
    case "mcp":
      return `Give ${scope} the ${change.server} MCP server`;
    case "spending_limit":
      return change.limitUsd === null
        ? `Remove the spending limit for ${scope}`
        : `Raise the spending limit for ${scope} to $${change.limitUsd}`;
  }
}

function payloadText(payload: unknown): string | null {
  if (payload === null || payload === undefined) return null;
  return typeof payload === "string"
    ? payload
    : JSON.stringify(payload, null, 2);
}

export function toItem(item: ApiInboxItem): InboxItem {
  const base = { id: item.key, createdAt: item.at, unread: !item.read };
  const subject = item.case;
  const caseLink = subject
    ? {
        kind: "case" as const,
        agentId: subject.agent.slug,
        caseId: subject.id,
      }
    : undefined;
  const title = subject ? caseLabel(subject) : "Guardrail request";

  if (item.kind === "approval" && item.approval) {
    const { approval } = item;
    const payload = payloadText(approval.payload);
    const details: InboxDetail[] = [
      { label: "Approves", value: item.group?.name ?? "Any operator" },
      ...(approval.level === "completion"
        ? []
        : [
            {
              label: approval.level === "tool" ? "Tool" : "Field",
              value: approval.target,
            },
          ]),
      ...(payload ? [{ label: "Request", value: payload }] : []),
    ];
    return {
      ...base,
      kind: "approval",
      title,
      summary: approvalSummary(approval),
      body:
        approval.reason ??
        "The agent asked for a person to approve this before it continues.",
      link: caseLink,
      details,
    };
  }

  if (item.kind === "guardrail" && item.guardrail) {
    const { guardrail } = item;
    const agent = guardrail.agent?.slug ?? null;
    return {
      ...base,
      kind: "guardrail",
      title,
      summary: guardrailSummary(guardrail.change, agent),
      body: guardrail.reason ?? "No reason was given.",
      link: { kind: "guardrail", requestId: guardrail.id, agentSlug: agent },
      details: [{ label: "Agent", value: agent ?? "Every agent" }],
    };
  }

  if (item.kind === "review" && item.review) {
    const { fields } = item.review;
    return {
      ...base,
      kind: "review",
      title,
      summary:
        fields.length === 1
          ? "1 field needs your review"
          : `${fields.length} fields need your review`,
      body: "Confirm the agent's answers or correct them on the Review tab.",
      link: caseLink && { ...caseLink, view: "review" },
      details: [{ label: "Fields", value: fields.join(", ") }],
    };
  }

  switch (item.kind) {
    case "memory":
      return {
        ...base,
        kind: "memory",
        title,
        summary: "The agent proposed a rule for its memory",
        body: item.message ?? "",
        link: caseLink && { ...caseLink, view: "review" },
      };
    case "mention":
      return {
        ...base,
        kind: "mention",
        title: `${item.group?.name ?? "Your group"} was mentioned`,
        ...(item.group ? { group: item.group.name } : {}),
        summary: subject ? `On ${caseLabel(subject)}` : "",
        body: item.message ?? "",
        link: caseLink,
      };
    case "assigned":
      return {
        ...base,
        kind: "assignment",
        title: "You were assigned",
        summary: subject ? caseLabel(subject) : "",
        body: "Open the case to pick up where the agent left off.",
        link: caseLink,
      };
    default:
      return {
        ...base,
        kind: "case-update",
        title,
        summary: `Waiting on ${item.group?.name ?? "your group"}`,
        body: "The case is waiting on your group before it can continue.",
        link: caseLink,
      };
  }
}

/** A synced item as the inbox API returns it, with its group's name. */
export function syncedItem(
  row: SyncInboxItem,
  groups: readonly { id: string; slug: string; name: string }[],
): ApiInboxItem {
  const group = groups.find((g) => g.id === row.groupId) ?? null;
  return {
    key: row.id,
    kind: row.kind,
    at: row.at,
    read: row.read,
    case: row.case && {
      id: row.case.id,
      agent: { id: row.case.agentId, slug: row.case.agentSlug },
      title: row.case.title,
      status: row.case.status,
    },
    group,
    message: row.message,
    approval: row.approval,
    guardrail: row.guardrail && {
      id: row.guardrail.id,
      agent:
        row.guardrail.agentId && row.guardrail.agentSlug
          ? { id: row.guardrail.agentId, slug: row.guardrail.agentSlug }
          : null,
      change: row.guardrail.change as NonNullable<
        ApiInboxItem["guardrail"]
      >["change"],
      reason: row.guardrail.reason,
      requestedBy: row.guardrail.requestedBy,
    },
    review: row.review && { fields: [...row.review.fields] },
  };
}
