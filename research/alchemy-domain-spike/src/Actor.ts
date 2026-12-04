import * as Domain from "@alchemy.run/domain";
import * as Headers from "effect/http/Headers";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { OrgId, UserId } from "./ids.ts";

export const Role = Schema.Literals([
  "owner",
  "admin",
  "developer",
  "operator",
  "member",
]);

/** Who is acting: a person in one org, or the platform (the case runtime). */
export const Actor = Schema.Union([
  Schema.TaggedStruct("Member", {
    orgId: OrgId,
    userId: UserId,
    role: Role,
    /** Agents a member's groups reach; owners and admins see every agent. */
    agents: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("System", { orgId: OrgId, name: Schema.String }),
]);
export type Actor = typeof Actor.Type;

export class CurrentActor extends Domain.RequestContext<CurrentActor>()(
  "Cases/CurrentActor",
  Actor,
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  {},
) {}

/** Authenticates a request and provides its actor. Authorization is each command's and view's. */
export class Session extends RpcMiddleware.Service<
  Session,
  { provides: CurrentActor }
>()("Cases/Session", { error: Unauthorized }) {}

/** Spike only: the bearer token is the actor as JSON, unsigned. A real one is a Better Auth session. */
export const sessionClient = (actor: Actor) =>
  RpcMiddleware.layerClient(Session, ({ request, next }) =>
    next({
      ...request,
      headers: Headers.set(
        request.headers,
        "authorization",
        `Bearer ${btoa(JSON.stringify(actor))}`,
      ),
    }),
  );

export const seesAll = (actor: Actor) =>
  actor._tag === "System" || actor.role === "owner" || actor.role === "admin";
