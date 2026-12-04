import * as Effect from "effect/Effect";
import { CaseId, OrgId } from "../src/ids.ts";
import { agentActor, clientAs, person } from "./lib.ts";

const org = "org_smoke" + Date.now();
const caseId = CaseId.make(org + ".1");
const program = Effect.gen(function* () {
  const agent = yield* clientAs(agentActor(org, "agent_a"));
  const owner = yield* clientAs(person(org, "u_owner", "owner"));
  const outsider = yield* clientAs(person(org, "u_member", "member", ["agent_b"]));
  const opened = yield* agent.OpenCase({ caseId, orgId: OrgId.make(org), agentId: "agent_a", title: "Smoke" });
  console.log("open", JSON.stringify(opened));
  const posted = yield* agent.PostMessage({ caseId, text: "hello" });
  console.log("post", JSON.stringify(posted));
  const detail = yield* owner.CaseDetail.get(caseId, { atLeast: { stream: posted.stream, version: posted.version } });
  console.log("detail", JSON.stringify(detail));
  const list = yield* owner.CasesList({ orgId: OrgId.make(org), agentId: null, status: null }, { take: 10 });
  console.log("list", JSON.stringify(list));
  const denied = yield* outsider.CaseDetail.get(caseId).pipe(Effect.flip, Effect.map((e) => e._tag), Effect.orElseSucceed(() => "allowed!"));
  console.log("outsider read", denied);
});
Effect.runPromise(program.pipe(Effect.scoped)).then(
  () => process.exit(0),
  (e) => {
    console.error("FAILED", e);
    process.exit(1);
  },
);
