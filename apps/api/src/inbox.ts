// The inbox (design doc 06): cases waiting on the person's groups, mentions
// of their groups, cases assigned to them, approvals and memory rules (spec
// 10) they may decide, fields to review on cases they can work, and, for
// Owners and Admins, pending guardrail requests. Computed on read from
// membership, assignment and access; read marks are kept per item key. The
// inbox route and live sync (sync/org-sync.ts) both read it from here.

import type { Tx } from "@preprocess/db/client";
import { agents, groupMembers, groups } from "@preprocess/db/schema/access";
import {
  caseApprovals,
  caseAssignees,
  caseMentions,
  cases,
  inboxReads,
} from "@preprocess/db/schema/cases";
import {
  guardrailRequests,
  type GuardrailChange,
} from "@preprocess/db/schema/guardrails";
import { agentMemories } from "@preprocess/db/schema/memories";
import { and, desc, eq, inArray, isNotNull, ne, notInArray } from "drizzle-orm";

import { mayApprove } from "./access.ts";
import type { Caller } from "./caller.ts";

const MENTIONS = 200;

type CaseStatus = (typeof cases.$inferSelect)["status"];

export type InboxItem = {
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
  case: {
    id: string;
    agent: { id: string; slug: string };
    title: string | null;
    status: CaseStatus;
  } | null;
  group: { id: string; slug: string; name: string } | null;
  message: string | null;
  approval: {
    id: string;
    level: "tool" | "field" | "completion";
    target: string;
    payload: unknown;
    reason: string | null;
  } | null;
  guardrail: {
    id: string;
    agent: { id: string; slug: string } | null;
    change: GuardrailChange;
    reason: string | null;
    requestedBy: { type: string; id: string };
  } | null;
  review: { fields: string[] } | null;
};

const caseColumns = {
  id: cases.id,
  agentId: cases.agentId,
  agentSlug: agents.slug,
  title: cases.title,
  status: cases.status,
};

const caseOf = (row: {
  id: string;
  agentId: string;
  agentSlug: string;
  title: string | null;
  status: CaseStatus;
}) => ({
  id: row.id,
  agent: { id: row.agentId, slug: row.agentSlug },
  title: row.title,
  status: row.status,
});

/** A person's inbox, newest first. */
export const inboxItems = async (
  tx: Tx,
  caller: Caller & { type: "person" },
): Promise<InboxItem[]> => {
  const { userId } = caller;
  const decidesGuardrails = caller.role === "owner" || caller.role === "admin";
  const group = { id: groups.id, slug: groups.slug, name: groups.name };
  const [
    waiting,
    mentions,
    assigned,
    approvals,
    requests,
    proposals,
    reviews,
    reads,
  ] = await Promise.all([
    tx
      .select({ ...caseColumns, since: cases.waitingSince, group })
      .from(cases)
      .innerJoin(agents, eq(agents.id, cases.agentId))
      .innerJoin(groups, eq(groups.id, cases.waitingOnGroupId))
      .innerJoin(
        groupMembers,
        and(
          eq(groupMembers.groupId, cases.waitingOnGroupId),
          eq(groupMembers.userId, userId),
        ),
      )
      .where(eq(cases.status, "waiting")),
    tx
      .select({
        ...caseColumns,
        mentionId: caseMentions.id,
        message: caseMentions.message,
        at: caseMentions.at,
        group,
      })
      .from(caseMentions)
      .innerJoin(cases, eq(cases.id, caseMentions.caseId))
      .innerJoin(agents, eq(agents.id, cases.agentId))
      .innerJoin(groups, eq(groups.id, caseMentions.groupId))
      .innerJoin(
        groupMembers,
        and(
          eq(groupMembers.groupId, caseMentions.groupId),
          eq(groupMembers.userId, userId),
        ),
      )
      .where(ne(caseMentions.by, `person:${userId}`))
      .orderBy(desc(caseMentions.at))
      .limit(MENTIONS),
    tx
      .select({ ...caseColumns, at: caseAssignees.assignedAt })
      .from(caseAssignees)
      .innerJoin(cases, eq(cases.id, caseAssignees.caseId))
      .innerJoin(agents, eq(agents.id, cases.agentId))
      .where(
        and(
          eq(caseAssignees.userId, userId),
          notInArray(cases.status, ["completed", "cancelled"]),
        ),
      ),
    tx
      .select({
        ...caseColumns,
        approvalId: caseApprovals.id,
        level: caseApprovals.level,
        target: caseApprovals.target,
        payload: caseApprovals.payload,
        reason: caseApprovals.reason,
        at: caseApprovals.requestedAt,
        groupId: groups.id,
        groupSlug: groups.slug,
        groupName: groups.name,
      })
      .from(caseApprovals)
      .innerJoin(cases, eq(cases.id, caseApprovals.caseId))
      .innerJoin(agents, eq(agents.id, cases.agentId))
      .leftJoin(groups, eq(groups.id, caseApprovals.groupId))
      .where(eq(caseApprovals.status, "pending")),
    decidesGuardrails
      ? tx
          .select({
            id: guardrailRequests.id,
            agentId: guardrailRequests.agentId,
            agentSlug: agents.slug,
            change: guardrailRequests.change,
            reason: guardrailRequests.reason,
            requestedByType: guardrailRequests.requestedByType,
            requestedBy: guardrailRequests.requestedBy,
            at: guardrailRequests.createdAt,
          })
          .from(guardrailRequests)
          .leftJoin(agents, eq(agents.id, guardrailRequests.agentId))
          .where(eq(guardrailRequests.status, "pending"))
      : [],
    tx
      .select({
        ...caseColumns,
        memoryId: agentMemories.id,
        text: agentMemories.text,
        at: agentMemories.proposedAt,
      })
      .from(agentMemories)
      .innerJoin(cases, eq(cases.id, agentMemories.caseId))
      .innerJoin(agents, eq(agents.id, cases.agentId))
      .where(eq(agentMemories.status, "proposed")),
    tx
      .select({
        ...caseColumns,
        fields: cases.reviewFields,
        since: cases.reviewSince,
      })
      .from(cases)
      .innerJoin(agents, eq(agents.id, cases.agentId))
      .where(
        and(
          inArray(cases.status, ["waiting", "completed"]),
          isNotNull(cases.reviewSince),
        ),
      ),
    tx
      .select({ key: inboxReads.itemKey })
      .from(inboxReads)
      .where(eq(inboxReads.userId, userId)),
  ]);
  // mayApprove is the approval rule; ask it once per agent and group.
  const decides = new Map<string, Promise<boolean>>();
  const mayDecide = (agentId: string, slug: string | null) => {
    const key = `${agentId}:${slug ?? ""}`;
    if (!decides.has(key))
      decides.set(key, mayApprove(tx, caller, agentId, slug));
    return decides.get(key)!;
  };
  const allowed = await Promise.all(
    approvals.map((a) => mayDecide(a.agentId, a.groupSlug)),
  );
  // Any operator decides a memory rule, like an approval naming no group.
  const decidesMemory = await Promise.all(
    proposals.map((m) => mayDecide(m.agentId, null)),
  );
  // Reviewing a field is working the case: any operator of the agent.
  const reviewable = await Promise.all(
    reviews.map((r) => mayDecide(r.agentId, null)),
  );
  const read = new Set(reads.map((r) => r.key));
  const none = { message: null, approval: null, guardrail: null, review: null };
  const all: Omit<InboxItem, "read">[] = [
    ...waiting.map((w) => {
      const at = (w.since ?? new Date(0)).toISOString();
      return {
        ...none,
        key: `waiting:${w.id}:${at}`,
        kind: "waiting" as const,
        at,
        case: caseOf(w),
        group: w.group,
      };
    }),
    ...mentions.map((m) => ({
      ...none,
      key: `mention:${m.mentionId}`,
      kind: "mention" as const,
      at: m.at.toISOString(),
      case: caseOf(m),
      group: m.group,
      message: m.message,
    })),
    ...assigned.map((a) => ({
      ...none,
      key: `assigned:${a.id}:${a.at.toISOString()}`,
      kind: "assigned" as const,
      at: a.at.toISOString(),
      case: caseOf(a),
      group: null,
    })),
    ...approvals
      .filter((_, i) => allowed[i])
      .map((a) => ({
        ...none,
        key: `approval:${a.approvalId}`,
        kind: "approval" as const,
        at: a.at.toISOString(),
        case: caseOf(a),
        group:
          a.groupId && a.groupSlug && a.groupName
            ? { id: a.groupId, slug: a.groupSlug, name: a.groupName }
            : null,
        approval: {
          id: a.approvalId,
          level: a.level,
          target: a.target,
          payload: a.payload,
          reason: a.reason,
        },
      })),
    ...requests.map((r) => ({
      ...none,
      key: `guardrail:${r.id}`,
      kind: "guardrail" as const,
      at: r.at.toISOString(),
      case: null,
      group: null,
      guardrail: {
        id: r.id,
        agent:
          r.agentId && r.agentSlug
            ? { id: r.agentId, slug: r.agentSlug }
            : null,
        change: r.change,
        reason: r.reason,
        requestedBy: { type: r.requestedByType, id: r.requestedBy },
      },
    })),
    ...proposals
      .filter((_, i) => decidesMemory[i])
      .map((m) => ({
        ...none,
        key: `memory:${m.memoryId}`,
        kind: "memory" as const,
        at: m.at.toISOString(),
        case: caseOf(m),
        group: null,
        message: m.text,
      })),
    ...reviews
      .filter((r, i) => reviewable[i] && r.fields.length)
      .map((r) => {
        const at = r.since!.toISOString();
        return {
          ...none,
          key: `review:${r.id}:${at}`,
          kind: "review" as const,
          at,
          case: caseOf(r),
          group: null,
          review: { fields: r.fields },
        };
      }),
  ];
  return all
    .map((i) => ({ ...i, read: read.has(i.key) }))
    .sort((a, b) => b.at.localeCompare(a.at));
};
