import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAgent, Session } from "../Actor.ts";
import { Forbidden } from "../Rejections.ts";
import { Case } from "./Case.aggregate.ts";
import { MessagePosted } from "./Case.events.ts";

/**
 * A case's thread: its state is only who may read it and how many messages
 * there are, and it emits only messages, so its `events` page through the
 * thread without a copy of the case's answers in every entry.
 */
export class CaseThread extends Domain.View(
  "CaseThread",
  {
    from: [Case],
    key: Case,
    middleware: [Session],
    rejects: [Forbidden],
    state: Schema.Struct({ orgId: Schema.String, agentId: Schema.String, messages: Schema.Number }),
    initial: { orgId: "", agentId: "", messages: 0 },
    events: [MessagePosted],
    evolve: {
      CaseOpened: (s, e) => ({ ...s, orgId: e.orgId, agentId: e.agentId }),
      MessagePosted: (s) => ({ ...s, messages: s.messages + 1 }),
    },
    emit: {
      CaseOpened: () => undefined,
    },
  },
  { description: "A case's messages, oldest first, a page at a time." },
) {}

export const CaseThreadLive = CaseThread.toLayer(
  Effect.succeed(
    Effect.fn(function* (_request, state) {
      if (state === null || state.orgId === "") return;
      if (!seesAgent(yield* CurrentActor, state.orgId, state.agentId)) return yield* new Forbidden({ reason: "case" });
    }),
  ),
);
