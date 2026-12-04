import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Actor, CurrentActor, Session, visibleAgents } from "../Actor.ts";
import { OrgId } from "../ids.ts";
import { Forbidden } from "../Rejections.ts";
import { Status } from "./Case.events.ts";
import { CaseIndex } from "./CaseIndex.projection.ts";
import { CaseRow, CaseStore, StatusCount } from "./CaseStore.ts";

/** The caller's org and the agents they see in it, or Forbidden. */
const scope = Effect.fn(function* (orgId: string, agentId: string | null) {
  const actor: Actor = yield* CurrentActor;
  if (actor._tag !== "System" && actor.orgId !== orgId) return yield* new Forbidden({ reason: "org" });
  const visible = visibleAgents(actor);
  if (agentId === null) return { actor, agents: visible };
  if (visible !== null && !visible.includes(agentId)) return yield* new Forbidden({ reason: "agent" });
  return { actor, agents: [agentId] };
});

export class CasesList extends Domain.Query(
  "CasesList",
  {
    input: { orgId: OrgId, agentId: Schema.NullOr(Schema.String), status: Schema.NullOr(Status) },
    success: CaseRow,
    paged: true,
    waitsFor: [CaseIndex],
    middleware: [Session],
    rejects: [Forbidden],
  },
  { description: "An org's cases the caller may see, newest first; one agent's with agentId." },
) {}

export const CasesListLive = CasesList.toLayer(
  Effect.gen(function* () {
    const store = yield* CaseStore;
    return Effect.fn(function* ({ orgId, agentId, status }, page) {
      const { agents } = yield* scope(orgId, agentId);
      return yield* store.list({ orgId, agents, status }, page);
    });
  }),
  { take: { default: 50, max: 200 } },
);

export class Inbox extends Domain.Query(
  "Inbox",
  {
    input: { orgId: OrgId },
    success: CaseRow,
    paged: true,
    waitsFor: [CaseIndex],
    middleware: [Session],
    rejects: [Forbidden],
  },
  { description: "Cases waiting on the caller: a pending approval, or assigned to them." },
) {}

export const InboxLive = Inbox.toLayer(
  Effect.gen(function* () {
    const store = yield* CaseStore;
    return Effect.fn(function* ({ orgId }, page) {
      const { actor, agents } = yield* scope(orgId, null);
      const userId = actor._tag === "Person" ? actor.userId : "";
      return yield* store.inbox({ orgId, agents, status: null, userId }, page);
    });
  }),
  { take: { default: 50, max: 200 } },
);

export class CaseCounts extends Domain.Query(
  "CaseCounts",
  {
    input: { orgId: OrgId, agentId: Schema.NullOr(Schema.String) },
    success: Schema.Array(StatusCount),
    waitsFor: [CaseIndex],
    middleware: [Session],
    rejects: [Forbidden],
  },
  { description: "How many of the caller's visible cases are in each status." },
) {}

export const CaseCountsLive = CaseCounts.toLayer(
  Effect.gen(function* () {
    const store = yield* CaseStore;
    return Effect.fn(function* ({ orgId, agentId }) {
      const { agents } = yield* scope(orgId, agentId);
      return yield* store.counts({ orgId, agents, status: null });
    });
  }),
);
