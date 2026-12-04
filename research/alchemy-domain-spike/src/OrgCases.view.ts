import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAll, Session } from "./Actor.ts";
import { Case } from "./Case.aggregate.ts";
import { CaseRowChanged, emitRows, evolveRows, Rows } from "./CaseRow.ts";
import { OrgId } from "./ids.ts";
import { Forbidden } from "./Rejections.ts";

const byOrg = ({ event }: { event: { orgId: OrgId } }) => event.orgId;

/** Every case of an org, for Owners and Admins: the org's case list. One key (one Durable Object) per org. */
export class OrgCases extends Domain.View(
  "OrgCases",
  {
    from: [Case],
    key: OrgId,
    keyOf: {
      CaseCreated: byOrg,
      CaseStatusChanged: byOrg,
      CaseAssigned: byOrg,
      ApprovalRequested: byOrg,
      ApprovalDecided: byOrg,
    },
    middleware: [Session],
    rejects: [Forbidden],
    state: Schema.Struct({ rows: Rows }),
    initial: { rows: {} },
    evolve: {
      CaseCreated: (v, e, ctx) => ({
        rows: evolveRows.CaseCreated(v.rows, e, ctx),
      }),
      CaseStatusChanged: (v, e, ctx) => ({
        rows: evolveRows.CaseStatusChanged(v.rows, e, ctx),
      }),
      CaseAssigned: (v, e, ctx) => ({
        rows: evolveRows.CaseAssigned(v.rows, e, ctx),
      }),
      ApprovalRequested: (v, e, ctx) => ({
        rows: evolveRows.ApprovalRequested(v.rows, e, ctx),
      }),
      ApprovalDecided: (v, e, ctx) => ({
        rows: evolveRows.ApprovalDecided(v.rows, e, ctx),
      }),
    },
    events: [CaseRowChanged],
    emit: emitRows,
  },
  { description: "Every case of an organization, as the case list shows it." },
) {}

/** The key says whose cases these are: only that org's Owners and Admins, or its system actor, may read it. */
export const OrgCasesLive = OrgCases.toLayer(
  Effect.succeed(
    Effect.fn(function* (request) {
      const actor = yield* CurrentActor;
      if (actor.orgId !== request.key || !seesAll(actor)) {
        return yield* new Forbidden({ reason: "org" });
      }
    }),
  ),
);
