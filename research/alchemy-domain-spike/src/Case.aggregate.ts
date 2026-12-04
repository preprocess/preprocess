import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAll, type Actor } from "./Actor.ts";
import {
  ApprovalDecided,
  ApprovalRequested,
  CaseAssigned,
  CaseCreated,
  CaseStatusChanged,
  Status,
} from "./Case.events.ts";
import {
  AssignCase,
  ChangeStatus,
  CreateCase,
  DecideApproval,
  RequestApproval,
} from "./Case.commands.ts";
import { CaseId, OrgId, UserId } from "./ids.ts";
import {
  ApprovalNotPending,
  CaseClosed,
  CaseExists,
  Forbidden,
  NoSuchCase,
} from "./Rejections.ts";

const Open = Schema.TaggedStruct("Open", {
  orgId: OrgId,
  agentId: Schema.String,
  status: Status,
  assigneeIds: Schema.Array(UserId),
  pending: Schema.Array(Schema.String),
});
type Open = typeof Open.Type;
const CaseState = Schema.Union([Schema.TaggedStruct("None", {}), Open]);
type CaseState = typeof CaseState.Type;

const TERMINAL: ReadonlyArray<Status> = ["completed", "failed", "cancelled"];
const by = (actor: Actor) =>
  actor._tag === "Member"
    ? { kind: "user" as const, id: actor.userId }
    : { kind: "system" as const, id: actor.name };

/** Tenant isolation lives here: an actor acts only on its own org's cases, and only on agents it may see. */
const mayAct = (actor: Actor, orgId: string, agentId: string) =>
  actor.orgId === orgId &&
  (seesAll(actor) ||
    (actor._tag === "Member" && actor.agents.includes(agentId)));

const authorized = Effect.fn(function* (s: CaseState) {
  if (s._tag !== "Open") return yield* new NoSuchCase();
  const actor = yield* CurrentActor;
  if (!mayAct(actor, s.orgId, s.agentId)) return yield* new NoSuchCase();
  return { open: s, actor };
});

export class Case extends Domain.Aggregate("Case", {
  id: CaseId,
  state: CaseState,
  initial: { _tag: "None" },
  commands: [
    CreateCase,
    ChangeStatus,
    AssignCase,
    RequestApproval,
    DecideApproval,
  ],
  keyOf: (command) => command.caseId,
  decide: {
    CreateCase: Effect.fn(function* (s, cmd) {
      if (s._tag !== "None") return yield* new CaseExists();
      const actor = yield* CurrentActor;
      if (!mayAct(actor, cmd.orgId, cmd.agentId))
        return yield* new Forbidden({ reason: "agent" });
      return [
        new CaseCreated({
          orgId: cmd.orgId,
          agentId: cmd.agentId,
          title: cmd.title,
          source: cmd.source,
          by: by(actor),
        }),
      ];
    }),
    ChangeStatus: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* authorized(s);
      if (TERMINAL.includes(open.status))
        return yield* new CaseClosed({ status: open.status });
      if (open.status === cmd.to) return [];
      return [
        new CaseStatusChanged({
          orgId: open.orgId,
          agentId: open.agentId,
          from: open.status,
          to: cmd.to,
          by: by(actor),
        }),
      ];
    }),
    AssignCase: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* authorized(s);
      return [
        new CaseAssigned({
          orgId: open.orgId,
          agentId: open.agentId,
          assigneeIds: cmd.assigneeIds,
          by: by(actor),
        }),
      ];
    }),
    RequestApproval: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* authorized(s);
      if (TERMINAL.includes(open.status))
        return yield* new CaseClosed({ status: open.status });
      const scope = { orgId: open.orgId, agentId: open.agentId };
      return [
        new ApprovalRequested({
          ...scope,
          approvalId: cmd.approvalId,
          level: cmd.level,
          target: cmd.target,
        }),
        ...(open.status === "waiting"
          ? []
          : [
              new CaseStatusChanged({
                ...scope,
                from: open.status,
                to: "waiting",
                by: by(actor),
              }),
            ]),
      ];
    }),
    DecideApproval: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* authorized(s);
      if (!open.pending.includes(cmd.approvalId))
        return yield* new ApprovalNotPending();
      const scope = { orgId: open.orgId, agentId: open.agentId };
      const last = open.pending.length === 1;
      return [
        new ApprovalDecided({
          ...scope,
          approvalId: cmd.approvalId,
          decision: cmd.decision,
          by: by(actor),
        }),
        ...(last && open.status === "waiting"
          ? [
              new CaseStatusChanged({
                ...scope,
                from: "waiting",
                to: "running",
                by: by(actor),
              }),
            ]
          : []),
      ];
    }),
  },
  evolve: {
    CaseCreated: (_, e) => ({
      _tag: "Open" as const,
      orgId: e.orgId,
      agentId: e.agentId,
      status: "queued" as const,
      assigneeIds: [],
      pending: [],
    }),
    CaseStatusChanged: (s, e) =>
      s._tag === "Open" ? { ...s, status: e.to } : s,
    CaseAssigned: (s, e) =>
      s._tag === "Open" ? { ...s, assigneeIds: e.assigneeIds } : s,
    ApprovalRequested: (s, e) =>
      s._tag === "Open" ? { ...s, pending: [...s.pending, e.approvalId] } : s,
    ApprovalDecided: (s, e) =>
      s._tag === "Open"
        ? { ...s, pending: s.pending.filter((id) => id !== e.approvalId) }
        : s,
  },
}) {}
