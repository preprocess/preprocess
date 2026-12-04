/// <reference types="node" />
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { CurrentActor } from "../src/Actor.ts";
import { Case } from "../src/Case/Case.aggregate.ts";
import { OpenCase, PostMessage, ProposeAnswer } from "../src/Case/Case.commands.ts";
import { CaseId, OrgId } from "../src/ids.ts";
import { stats } from "./lib.ts";

/**
 * The Case aggregate's own decide and evolve, run without a Domain host through
 * Aggregate.predict: what "modelling + Verify only" would run inside our own
 * Durable Object. Times one case driven to N events, in process.
 */
const n = Number(process.argv[2] ?? 2000);
const orgId = OrgId.make("org_predict");
const caseId = CaseId.make("org_predict.1");
const context = Context.make(CurrentActor, { _tag: "Agent", orgId, agentId: "agent_a" } as const);
const text = (i: number) => `Message ${i}: ` + "The customer's invoice lists two line items that don't match the purchase order; checking with finance. ".repeat(2);

let state: any = Case.definition.initial;
let version = 0;
const lat: Array<number> = [];
const tags: Record<string, number> = {};
const run = (command: any) => {
  const t0 = performance.now();
  const out: any = Case.predict(state, command, { now: DateTime.nowUnsafe(), version, context } as any);
  lat.push(performance.now() - t0);
  tags[out._tag] = (tags[out._tag] ?? 0) + 1;
  if (out._tag === "Accepted") {
    state = out.state;
    version += out.events.length;
  }
  return out;
};
const first = run(new OpenCase({ caseId, orgId, agentId: "agent_a", title: "Predicted case" }));
if (first._tag !== "Accepted") throw new Error(JSON.stringify(first));
for (let i = 1; version < n; i++) {
  run(i % 20 === 0 ? new ProposeAnswer({ caseId, field: `field_${i % 40}`, value: `value ${i}` }) : new PostMessage({ caseId, text: text(i) }));
}
console.log(JSON.stringify({ events: version, outcomes: tags, perCommandMs: stats(lat.slice(100)), messages: state.messages }));
