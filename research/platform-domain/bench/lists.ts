import * as Effect from "effect/Effect";
import { OrgId } from "../src/ids.ts";
import { clientAs, person, stats } from "./lib.ts";

/** Times the list queries through the Api, as an owner (every agent) and as a member whose groups reach 3 of 10 agents. */
const org = process.argv[2]!;
const runs = Number(process.argv[3] ?? 30);
const program = Effect.gen(function* () {
  const owner = yield* clientAs(person(org, "u_owner", "owner"));
  const member = yield* clientAs(person(org, "u_member", "member", ["agent_1", "agent_4", "agent_7"]));
  const orgId = OrgId.make(org);
  const cases: Record<string, () => Effect.Effect<unknown, unknown>> = {
    "owner: all cases, first page": () => owner.CasesList({ orgId, agentId: null, status: null }, { take: 50 }),
    "owner: one status, first page": () => owner.CasesList({ orgId, agentId: null, status: "waiting" }, { take: 50 }),
    "owner: one agent, first page": () => owner.CasesList({ orgId, agentId: "agent_3", status: null }, { take: 50 }),
    "member (3 agents): first page": () => member.CasesList({ orgId, agentId: null, status: null }, { take: 50 }),
    "member (3 agents): one status": () => member.CasesList({ orgId, agentId: null, status: "waiting" }, { take: 50 }),
    "member: inbox": () => member.Inbox({ orgId }, { take: 50 }),
    "owner: counts by status": () => owner.CaseCounts({ orgId, agentId: null }),
    "member (3 agents): counts by status": () => member.CaseCounts({ orgId, agentId: null }),
  };
  const out: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(cases)) {
    yield* run();
    const xs: Array<number> = [];
    let size = 0;
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const r: any = yield* run();
      xs.push(performance.now() - t0);
      size = Array.isArray(r) ? r.length : r.entries.length;
    }
    out[name] = { ...stats(xs), rows: size };
  }
  // Paging deep: 20 pages of 50.
  const deep: Array<number> = [];
  let cursor: string | null | undefined = undefined;
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    const page: any = yield* owner.CasesList({ orgId, agentId: null, status: null }, { take: 50, ...(cursor ? { after: cursor } : {}) });
    deep.push(performance.now() - t0);
    cursor = page.cursor;
  }
  out["owner: pages 1-20 by cursor"] = stats(deep);
  return out;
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
