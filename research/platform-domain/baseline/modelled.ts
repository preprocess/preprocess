import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { CurrentActor } from "../src/Actor.ts";
import { Case, CaseState } from "../src/Case/Case.aggregate.ts";
import * as Commands from "../src/Case/Case.commands.ts";

/**
 * "Modelling + Verify only": the verified Case aggregate's own decide and
 * evolve, run by our Durable Object through Aggregate.predict. Domain stores,
 * delivers and serves nothing here; the object keeps the events and state.
 */
const StoredState = Schema.toCodecJson(CaseState);
const encodeState = Schema.encodeSync(StoredState);
const decodeState = Schema.decodeSync(StoredState);
const classes = Commands as unknown as Record<string, new (input: object) => { readonly _tag: string }>;

export type Decided =
  | { readonly ok: true; readonly events: ReadonlyArray<{ readonly _tag: string }>; readonly state: unknown; readonly row: Row | null }
  | { readonly ok: false; readonly error: string };

export interface Row {
  readonly orgId: string;
  readonly agentId: string;
  readonly title: string;
  readonly status: string;
  readonly assignees: ReadonlyArray<string>;
  readonly pendingApprovals: number;
  readonly messages: number;
}

export const decide = (stored: unknown, version: number, actor: unknown, input: { readonly _tag: string }): Decided => {
  const Command = classes[input._tag];
  if (!Command) return { ok: false, error: "UnknownCommand" };
  const { _tag, ...fields } = input;
  const state = stored === null ? Case.definition.initial : decodeState(stored as any);
  const out: any = Case.predict(state as any, new Command(fields) as any, {
    now: DateTime.nowUnsafe(),
    version,
    context: Context.make(CurrentActor, actor as any),
  } as any);
  if (out._tag === "Rejected") return { ok: false, error: out.rejection._tag };
  if (out._tag !== "Accepted") return { ok: false, error: "Unpredictable" };
  const s = out.state as CaseState;
  return {
    ok: true,
    events: out.events,
    state: encodeState(s),
    row:
      s._tag === "Open"
        ? {
            orgId: s.orgId,
            agentId: s.agentId,
            title: s.title,
            status: s.status,
            assignees: s.assignees,
            pendingApprovals: [...s.approvals].filter(([, a]) => a.status === "pending").length,
            messages: s.messages,
          }
        : null,
  };
};
