import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Actor, CurrentActor, Session, Unauthorized } from "./Actor.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Actor));

/** Spike only: trusts the bearer token's actor. Production would read a Better Auth session here. */
export const SessionLive = Layer.succeed(
  Session,
  Effect.fn(function* (effect, { headers }) {
    const auth = Option.getOrUndefined(Headers.get(headers, "authorization"));
    const actor = auth?.startsWith("Bearer ")
      ? decode(atob(auth.slice(7)))
      : Option.none();
    if (Option.isNone(actor)) return yield* new Unauthorized();
    return yield* Effect.provideService(effect, CurrentActor, actor.value);
  }),
);
