// The cases as the sync pushes them, in Effect UI's stream-query shape
// (04_data/20_stream-queries.ts, fixtures/NoteSync.ts): a CaseSync service
// streams changes, and one LiveCases query entry folds them into the rows.
import { Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { CASE_STATUSES, type Case } from "../../shared/case";
import type { Frame } from "../../shared/feed";

export const CaseAssigneeSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  groups: Schema.Array(Schema.String),
});

/** shared/case.ts's Case as a Schema, the shape a backend would share. */
export const CaseSchema = Schema.Struct({
  id: Schema.String,
  agentId: Schema.String,
  orgId: Schema.String,
  title: Schema.NullOr(Schema.String),
  status: Schema.Literals(CASE_STATUSES),
  awaiting: Schema.Array(Schema.String),
  assignees: Schema.Array(CaseAssigneeSchema),
  externalId: Schema.NullOr(Schema.String),
  costCents: Schema.Number,
  previewBranch: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

// The Schema and the hand-written type agree both ways.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const schemaMatchesCase: Same<typeof CaseSchema.Type, Case> = true;
void schemaMatchesCase;

export type CaseChange =
  | { readonly _tag: "Snapshot"; readonly rows: readonly Case[] }
  | { readonly _tag: "Frame"; readonly frame: Frame };

/** The app's one sync connection for cases. */
export class CaseSync extends Context.Service<
  CaseSync,
  { readonly changes: Stream.Stream<CaseChange> }
>()("cases/CaseSync") {
  /**
   * A CaseSync over the in-page feed: the rows generated at boot, then the
   * frames shared/feed.ts pushes to `subscribe`'s listeners.
   */
  static local(
    rows: readonly Case[],
    subscribe: (listener: (frame: Frame) => void) => () => void,
  ) {
    return Layer.succeed(CaseSync, {
      changes: Stream.concat(
        Stream.succeed<CaseChange>({ _tag: "Snapshot", rows }),
        Stream.callback<CaseChange>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              subscribe((frame) =>
                Queue.offerUnsafe(queue, { _tag: "Frame", frame }),
              ),
            ),
            (unsubscribe) => Effect.sync(unsubscribe),
          ),
        ),
      ),
    });
  }
}

export type CaseRows = ReadonlyMap<string, Case>;

/** Folds one change into the rows. Unchanged rows keep their object. */
export function applyChange(rows: CaseRows, change: CaseChange): CaseRows {
  if (change._tag === "Snapshot")
    return new Map(change.rows.map((row) => [row.id, row]));
  const next = new Map(rows);
  for (const row of change.frame.upserts) next.set(row.id, row);
  for (const id of change.frame.deletes) next.delete(id);
  return next;
}

/** Every case of the org as one entry, kept current while it's watched. */
export class LiveCases extends Query.StreamService<LiveCases>()(
  "cases/LiveCases",
  {
    success: Schema.ReadonlyMap(Schema.String, CaseSchema),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const sync = yield* CaseSync;
      return () =>
        sync.changes.pipe(
          Stream.mapAccum(
            (): CaseRows => new Map(),
            (rows, change) => {
              const next = applyChange(rows, change);
              return [next, [next]] as const;
            },
          ),
        );
    }),
  );
}
