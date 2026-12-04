import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { Status } from "./Case.events.ts";
import { CaseId, UserId } from "./ids.ts";

/** A case as the case list shows it: the spike's version of SyncCase (packages/sync/src/protocol.ts). */
export const CaseRow = Schema.Struct({
  id: CaseId,
  agentId: Schema.String,
  status: Status,
  title: Schema.NullOr(Schema.String),
  source: Schema.Literals(["api", "app", "mcp", "schedule"]),
  assigneeIds: Schema.Array(UserId),
  pendingApprovals: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type CaseRow = typeof CaseRow.Type;

/** One row changed: what a list applies, keyed by id. */
export class CaseRowChanged extends Domain.Event("CaseRowChanged", {
  row: CaseRow,
}) {}

export const Rows = Schema.Record(Schema.String, CaseRow);
export type Rows = typeof Rows.Type;

type Ctx = {
  readonly at: DateTime.Utc;
  readonly source: { readonly id: string };
};
const iso = (at: DateTime.Utc) => DateTime.formatIso(at);
const touch = (
  rows: Rows,
  ctx: Ctx,
  change: (row: CaseRow) => CaseRow,
): Rows => {
  const row = rows[ctx.source.id];
  return row
    ? { ...rows, [ctx.source.id]: { ...change(row), updatedAt: iso(ctx.at) } }
    : rows;
};

/** The fold both list views share: every case event changes its row. */
export const evolveRows = {
  CaseCreated: (
    rows: Rows,
    e: { agentId: string; title: string | null; source: CaseRow["source"] },
    ctx: Ctx,
  ): Rows => ({
    ...rows,
    [ctx.source.id]: {
      id: CaseId.make(ctx.source.id),
      agentId: e.agentId,
      status: "queued",
      title: e.title,
      source: e.source,
      assigneeIds: [],
      pendingApprovals: 0,
      createdAt: iso(ctx.at),
      updatedAt: iso(ctx.at),
    },
  }),
  CaseStatusChanged: (rows: Rows, e: { to: CaseRow["status"] }, ctx: Ctx) =>
    touch(rows, ctx, (r) => ({ ...r, status: e.to })),
  CaseAssigned: (
    rows: Rows,
    e: { assigneeIds: ReadonlyArray<UserId> },
    ctx: Ctx,
  ) => touch(rows, ctx, (r) => ({ ...r, assigneeIds: e.assigneeIds })),
  ApprovalRequested: (rows: Rows, _e: unknown, ctx: Ctx) =>
    touch(rows, ctx, (r) => ({
      ...r,
      pendingApprovals: r.pendingApprovals + 1,
    })),
  ApprovalDecided: (rows: Rows, _e: unknown, ctx: Ctx) =>
    touch(rows, ctx, (r) => ({
      ...r,
      pendingApprovals: Math.max(0, r.pendingApprovals - 1),
    })),
};

/** Emit the changed row, so a live list applies one row per change instead of the whole state. */
const changed = (
  _e: unknown,
  ctx: {
    readonly source: { readonly id: string };
    readonly after: { rows: Rows } | null;
  },
) => {
  const row = ctx.after?.rows[ctx.source.id];
  return row ? new CaseRowChanged({ row }) : undefined;
};
export const emitRows = {
  CaseCreated: changed,
  CaseStatusChanged: changed,
  CaseAssigned: changed,
  ApprovalRequested: changed,
  ApprovalDecided: changed,
};
