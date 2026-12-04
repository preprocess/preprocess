import type * as Domain from "@alchemy.run/domain";
import type { RuntimeContext } from "alchemy";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Status } from "./Case.events.ts";

/** One row of the cases list, as the projection writes it and the list queries read it. */
export const CaseRow = Schema.Struct({
  caseId: Schema.String,
  orgId: Schema.String,
  agentId: Schema.String,
  title: Schema.String,
  status: Status,
  assignees: Schema.Array(Schema.String),
  pendingApprovals: Schema.Number,
  messages: Schema.Number,
  lastMessage: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
  /** The CaseDetail entry the row was written from: a replayed write never overwrites a newer one. */
  version: Schema.Number,
});
export type CaseRow = typeof CaseRow.Type;

export const StatusCount = Schema.Struct({ status: Status, count: Schema.Number });

/** Rows sort newest first by `updatedAt`, then `caseId`. */
export const cursorOf = (row: CaseRow) => `${row.updatedAt}:${row.caseId}`;
export const parseCursor = (cursor: string) => {
  const split = cursor.indexOf(":");
  return { updatedAt: Number(cursor.slice(0, split)), caseId: cursor.slice(split + 1) };
};

export interface ListFilter {
  readonly orgId: string;
  /** null: every agent of the org. */
  readonly agents: ReadonlyArray<string> | null;
  readonly status: string | null;
}

/** The cases table: written by CaseIndex, read by the list queries. */
export class CaseStore extends Context.Service<
  CaseStore,
  {
    readonly upsert: (rows: ReadonlyArray<CaseRow>) => Effect.Effect<void, never, RuntimeContext>;
    readonly remove: (caseIds: ReadonlyArray<string>) => Effect.Effect<void, never, RuntimeContext>;
    readonly list: (
      filter: ListFilter,
      page: Domain.Query.PageRequest,
    ) => Effect.Effect<Domain.Query.Page<CaseRow>, never, RuntimeContext>;
    /** Cases waiting on a person: a pending approval, or assigned to them. */
    readonly inbox: (
      filter: ListFilter & { readonly userId: string },
      page: Domain.Query.PageRequest,
    ) => Effect.Effect<Domain.Query.Page<CaseRow>, never, RuntimeContext>;
    readonly counts: (
      filter: ListFilter,
    ) => Effect.Effect<ReadonlyArray<typeof StatusCount.Type>, never, RuntimeContext>;
  }
>()("Preprocess/CaseStore") {}
