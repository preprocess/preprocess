import * as Effect from "effect/Effect";
import { CaseId, OrgId } from "../src/ids.ts";
import { admin, agentActor, clientAs, person, stats } from "./lib.ts";

/** Opens one case and drives it to N events, timing each command; waits until the view and the cases row caught up. */
const [org, n] = [process.argv[2]!, Number(process.argv[3])];
const caseId = CaseId.make(`${org}.${n}`);
const text = (i: number) => `Message ${i}: ` + "The customer's invoice lists two line items that don't match the purchase order; checking with finance. ".repeat(2);

const program = Effect.gen(function* () {
  const agent = yield* clientAs(agentActor(org, "agent_a"));
  const editor = yield* clientAs(person(org, "u_editor", "member", ["agent_a"]));
  const lat: Record<string, Array<number>> = { PostMessage: [], ProposeAnswer: [], EnterAnswer: [], ChangeStatus: [] };
  let last = yield* agent.OpenCase({ caseId, orgId: OrgId.make(org), agentId: "agent_a", title: `Case with ${n} events` });
  let events = 1;
  let i = 0;
  while (events < n) {
    i++;
    const t0 = performance.now();
    let kind: string;
    if (i % 20 === 0) {
      kind = "ProposeAnswer";
      last = yield* agent.ProposeAnswer({ caseId, field: `field_${i % 40}`, value: `value ${i}` }).pipe(
        Effect.catchTag("AnswerLocked", () => agent.PostMessage({ caseId, text: text(i) })),
      );
    } else if (i % 47 === 0) {
      kind = "EnterAnswer";
      last = yield* editor.EnterAnswer({ caseId, field: `field_${i % 40}`, value: `entered ${i}` });
    } else if (i % 31 === 0) {
      kind = "ChangeStatus";
      last = yield* agent.ChangeStatus({ caseId, to: i % 62 === 0 ? "waiting" : "running" });
    } else {
      kind = "PostMessage";
      last = yield* (i % 3 === 0 ? editor : agent).PostMessage({ caseId, text: text(i) });
    }
    lat[kind]!.push(performance.now() - t0);
    events = last.version;
  }
  // The view, then the cases row, at the last version.
  const tv = performance.now();
  yield* editor.CaseDetail.get(caseId, { atLeast: { stream: last.stream, version: last.version } });
  const viewWait = performance.now() - tv;
  let row: any = null;
  for (let k = 0; k < 600; k++) {
    row = yield* Effect.promise(() => admin(`/admin/row?id=${encodeURIComponent(caseId)}`));
    if (row && row.version >= last.version) break;
    yield* Effect.sleep("100 millis");
  }
  return {
    caseId,
    events: last.version,
    latency: Object.fromEntries(Object.entries(lat).filter(([, v]) => v.length).map(([k, v]) => [k, stats(v)])),
    viewWaitMs: +viewWait.toFixed(1),
    row,
  };
});
Effect.runPromise(program.pipe(Effect.scoped)).then(
  (r) => {
    console.log(JSON.stringify(r));
    process.exit(0);
  },
  (e) => {
    console.error("FAILED", e);
    process.exit(1);
  },
);
