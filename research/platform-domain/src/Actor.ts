import * as Domain from "@alchemy.run/domain";
import * as Headers from "effect/http/Headers";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { OrgId, UserId } from "./ids.ts";

export const Role = Schema.Literals(["owner", "admin", "member", "viewer"]);
export type Role = typeof Role.Type;

/**
 * Who is acting: a person in one org (with the agents their groups reach), the
 * runtime acting for one agent, or the platform itself.
 */
export const Actor = Schema.Union([
  Schema.TaggedStruct("Person", {
    orgId: OrgId,
    userId: UserId,
    role: Role,
    /** Agents the person's groups reach; owners and admins reach every agent. */
    agents: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("Agent", { orgId: OrgId, agentId: Schema.String }),
  Schema.TaggedStruct("System", { name: Schema.String }),
]);
export type Actor = typeof Actor.Type;

export class CurrentActor extends Domain.RequestContext<CurrentActor>()(
  "Preprocess/CurrentActor",
  Actor,
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

/** Authenticates a request and provides its actor. Authorization is each command's, view's and query's. */
export class Session extends RpcMiddleware.Service<Session, { provides: CurrentActor }>()(
  "Preprocess/Session",
  { error: Unauthorized },
) {}

/** Spike only: the bearer token is the actor as unsigned JSON. Production reads a Better Auth session. */
export const tokenOf = (actor: Actor) => btoa(JSON.stringify(actor));

export const sessionClient = (actor: Actor) =>
  RpcMiddleware.layerClient(Session, ({ request, next }) =>
    next({
      ...request,
      headers: Headers.set(request.headers, "authorization", `Bearer ${tokenOf(actor)}`),
    }),
  );

/** Whether an actor may see an agent's cases. */
export const seesAgent = (actor: Actor, orgId: string, agentId: string) =>
  actor._tag === "System" ||
  (actor.orgId === orgId &&
    (actor._tag === "Agent"
      ? actor.agentId === agentId
      : actor.role === "owner" || actor.role === "admin" || actor.agents.includes(agentId)));

/** The agents of an org an actor sees: null means every agent. */
export const visibleAgents = (actor: Actor): ReadonlyArray<string> | null =>
  actor._tag === "System"
    ? null
    : actor._tag === "Agent"
      ? [actor.agentId]
      : actor.role === "owner" || actor.role === "admin"
        ? null
        : actor.agents;

export const By = Schema.Struct({
  kind: Schema.Literals(["person", "agent", "system"]),
  id: Schema.String,
});
export type By = typeof By.Type;

export const byOf = (actor: Actor): By =>
  actor._tag === "Person"
    ? { kind: "person", id: actor.userId }
    : actor._tag === "Agent"
      ? { kind: "agent", id: actor.agentId }
      : { kind: "system", id: actor.name };
