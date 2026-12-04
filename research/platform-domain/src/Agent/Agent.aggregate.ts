import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, Session } from "../Actor.ts";
import { AgentKey, OrgId } from "../ids.ts";
import { AgentExists, Forbidden, NoSuchAgent } from "../Rejections.ts";

export class AgentCreated extends Domain.Event("AgentCreated", {
  orgId: OrgId,
  agentId: Schema.String,
  name: Schema.String,
}) {}
export class AgentRenamed extends Domain.Event("AgentRenamed", { name: Schema.String }) {}
export class AgentPaused extends Domain.Event("AgentPaused", {}) {}
export class AgentResumed extends Domain.Event("AgentResumed", {}) {}

export class CreateAgent extends Domain.Command("CreateAgent", {
  middleware: [Session],
  input: { agent: AgentKey, orgId: OrgId, agentId: Schema.String, name: Schema.String },
  events: [AgentCreated],
  rejects: [AgentExists, Forbidden],
}) {}
export class RenameAgent extends Domain.Command("RenameAgent", {
  middleware: [Session],
  input: { agent: AgentKey, name: Schema.String },
  events: [AgentRenamed],
  rejects: [NoSuchAgent, Forbidden],
}) {}
export class PauseAgent extends Domain.Command("PauseAgent", {
  middleware: [Session],
  input: { agent: AgentKey },
  events: [AgentPaused],
  rejects: [NoSuchAgent, Forbidden],
}) {}
export class ResumeAgent extends Domain.Command("ResumeAgent", {
  middleware: [Session],
  input: { agent: AgentKey },
  events: [AgentResumed],
  rejects: [NoSuchAgent, Forbidden],
}) {}

const Defined = Schema.TaggedStruct("Defined", {
  orgId: OrgId,
  agentId: Schema.String,
  name: Schema.String,
  paused: Schema.Boolean,
});
const AgentState = Schema.Union([Schema.TaggedStruct("None", {}), Defined]);
type AgentState = typeof AgentState.Type;

/** Owners and admins of the agent's org manage it. */
const manage = Effect.fn(function* (s: AgentState) {
  if (s._tag !== "Defined") return yield* new NoSuchAgent();
  const actor = yield* CurrentActor;
  const ok =
    actor._tag === "System" ||
    (actor._tag === "Person" && actor.orgId === s.orgId && (actor.role === "owner" || actor.role === "admin"));
  if (!ok) return yield* new NoSuchAgent();
  return s;
});

/** An agent's settings as the platform sees them (its code and runtime live elsewhere). */
export class Agent extends Domain.Aggregate("Agent", {
  id: AgentKey,
  state: AgentState,
  initial: { _tag: "None" },
  commands: [CreateAgent, RenameAgent, PauseAgent, ResumeAgent],
  keyOf: (command) => command.agent,
  decide: {
    CreateAgent: Effect.fn(function* (s, cmd) {
      if (s._tag !== "None") return yield* new AgentExists();
      const actor = yield* CurrentActor;
      const ok =
        actor._tag === "System" ||
        (actor._tag === "Person" && actor.orgId === cmd.orgId && (actor.role === "owner" || actor.role === "admin"));
      if (!ok || cmd.agent !== `${cmd.orgId}/${cmd.agentId}`) return yield* new Forbidden({ reason: "agent" });
      return [new AgentCreated({ orgId: cmd.orgId, agentId: cmd.agentId, name: cmd.name })];
    }),
    RenameAgent: Effect.fn(function* (s, cmd) {
      yield* manage(s);
      return [new AgentRenamed({ name: cmd.name })];
    }),
    PauseAgent: Effect.fn(function* (s) {
      const agent = yield* manage(s);
      return agent.paused ? [] : [new AgentPaused()];
    }),
    ResumeAgent: Effect.fn(function* (s) {
      const agent = yield* manage(s);
      return agent.paused ? [new AgentResumed()] : [];
    }),
  },
  evolve: {
    AgentCreated: (_, e) => ({ _tag: "Defined" as const, orgId: e.orgId, agentId: e.agentId, name: e.name, paused: false }),
    AgentRenamed: (s, e) => (s._tag === "Defined" ? { ...s, name: e.name } : s),
    AgentPaused: (s) => (s._tag === "Defined" ? { ...s, paused: true } : s),
    AgentResumed: (s) => (s._tag === "Defined" ? { ...s, paused: false } : s),
  },
}) {}
