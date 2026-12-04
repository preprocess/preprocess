/// <reference types="node" />
import * as Effect from "effect/Effect";
import { readFileSync, readdirSync } from "node:fs";
import { CaseId, OrgId } from "../src/ids.ts";
import { admin, agentActor, clientAs, person, stats } from "./lib.ts";

/** Where a Domain command's time goes: back-to-back vs spaced commands, reads, and workerd CPU per call. */
const org = process.argv[2]!;
const n = Number(process.argv[3] ?? 60);
const caseId = CaseId.make(`${org}.probe`);
const text = (i: number) => `Message ${i}: ` + "The customer's invoice lists two line items that don't match the purchase order; checking with finance. ".repeat(2);

/** User+system CPU of every workerd process, in ms. */
const workerdCpu = () => {
  let ticks = 0;
  for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
    try {
      const comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      if (comm !== "workerd") continue;
      const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
      ticks += Number(f[11]) + Number(f[12]);
    } catch {}
  }
  return ticks * 10;
};

const phase = <A>(label: string, count: number, gapMs: number, run: (i: number) => Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    yield* Effect.sleep("1 second");
    const xs: Array<number> = [];
    const c0 = workerdCpu();
    let busy = 0;
    for (let i = 0; i < count; i++) {
      const t0 = performance.now();
      yield* run(i);
      const dt = performance.now() - t0;
      xs.push(dt);
      busy += dt;
      if (gapMs) yield* Effect.sleep(`${gapMs} millis`);
    }
    yield* Effect.sleep("1 second");
    const cpu = workerdCpu() - c0;
    return [label, { ...stats(xs), workerdCpuMsPerCall: +(cpu / count).toFixed(1) }] as const;
  });

const program = Effect.gen(function* () {
  const agent = yield* clientAs(agentActor(org, "agent_a"));
  const editor = yield* clientAs(person(org, "u_editor", "member", ["agent_a"]));
  yield* agent.OpenCase({ caseId, orgId: OrgId.make(org), agentId: "agent_a", title: "Probe" });
  let k = 0;
  const out = [
    yield* phase("PostMessage back to back", n, 0, () => agent.PostMessage({ caseId, text: text(k++) })),
    yield* phase("PostMessage, 300 ms apart", n, 300, () => agent.PostMessage({ caseId, text: text(k++) })),
    yield* phase("CaseDetail.get (view read)", n, 0, () => editor.CaseDetail.get(caseId)),
    yield* phase("Worker route + D1 read", n, 0, () => Effect.promise(() => admin(`/admin/row?id=${encodeURIComponent(caseId)}`))),
  ];
  return Object.fromEntries(out);
});
Effect.runPromise(program.pipe(Effect.scoped)).then(
  (r) => { console.log(JSON.stringify(r)); process.exit(0); },
  (e) => { console.error("FAILED", e); process.exit(1); },
);
