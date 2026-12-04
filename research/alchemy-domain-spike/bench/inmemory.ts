// Runs the Cases model in memory through the Api's real middleware:
// tenant isolation, the approval flow, and the org list view.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CurrentActor, Session, type Actor } from "../src/Actor.ts";
import { Cases, CasesHandlers } from "../src/Cases.model.ts";
import { CasesApi } from "../src/CasesApi.api.ts";
import { ApprovalId, CaseId, OrgId, UserId, agentKey } from "../src/ids.ts";

const asActor = (actor: Actor) =>
  Layer.succeed(Session, (effect) =>
    Effect.provideService(effect, CurrentActor, actor),
  );
const owner = (org: string): Actor => ({
  _tag: "Member",
  orgId: OrgId.make(org),
  userId: UserId.make(`${org}-owner`),
  role: "owner",
  agents: [],
});
const member = (org: string, agents: string[]): Actor => ({
  _tag: "Member",
  orgId: OrgId.make(org),
  userId: UserId.make(`${org}-m`),
  role: "member",
  agents,
});
const runtime: Actor = {
  _tag: "System",
  orgId: OrgId.make("org_a"),
  name: "case-runtime",
};

const Live = Cases.layer(CasesHandlers).pipe(
  Layer.provideMerge(Domain.InMemory),
);

const program = Effect.gen(function* () {
  const a = yield* CasesApi.clientInProcess.pipe(
    Effect.provide(asActor(owner("org_a"))),
  );
  const b = yield* CasesApi.clientInProcess.pipe(
    Effect.provide(asActor(owner("org_b"))),
  );
  const m = yield* CasesApi.clientInProcess.pipe(
    Effect.provide(asActor(member("org_a", ["agent_1"]))),
  );
  const rt = yield* CasesApi.clientInProcess.pipe(
    Effect.provide(asActor(runtime)),
  );
  const out: Record<string, unknown> = {};

  const c1 = CaseId.make("case_1");
  const c2 = CaseId.make("case_2");
  yield* a.CreateCase({
    caseId: c1,
    orgId: OrgId.make("org_a"),
    agentId: "agent_1",
    title: "Invoice 1",
    source: "app",
  });
  yield* a.CreateCase({
    caseId: c2,
    orgId: OrgId.make("org_a"),
    agentId: "agent_2",
    title: "Invoice 2",
    source: "api",
  });
  out.orgBCreatesInOrgA = yield* b
    .CreateCase({
      caseId: CaseId.make("case_x"),
      orgId: OrgId.make("org_a"),
      agentId: "agent_1",
      title: null,
      source: "api",
    })
    .pipe(
      Effect.as("allowed"),
      Effect.catch((e) => Effect.succeed((e as any)._tag)),
    );
  out.orgBChangesOrgACase = yield* b
    .ChangeStatus({ caseId: c1, to: "cancelled" })
    .pipe(
      Effect.as("allowed"),
      Effect.catch((e) => Effect.succeed((e as any)._tag)),
    );
  out.memberOnOtherAgent = yield* m
    .AssignCase({ caseId: c2, assigneeIds: [] })
    .pipe(
      Effect.as("allowed"),
      Effect.catch((e) => Effect.succeed((e as any)._tag)),
    );

  yield* rt.ChangeStatus({ caseId: c1, to: "running" });
  yield* rt.RequestApproval({
    caseId: c1,
    approvalId: ApprovalId.make("ap_1"),
    level: "tool",
    target: "send_email",
  });
  yield* m.DecideApproval(
    { caseId: c1, approvalId: ApprovalId.make("ap_1"), decision: "approved" },
    { consistency: "strong" },
  );
  out.decideTwice = yield* m
    .DecideApproval({
      caseId: c1,
      approvalId: ApprovalId.make("ap_1"),
      decision: "approved",
    })
    .pipe(
      Effect.as("allowed"),
      Effect.catch((e) => Effect.succeed((e as any)._tag)),
    );

  const list = yield* a.OrgCases.get(OrgId.make("org_a"));
  out.orgList = Object.values(list?.rows ?? {}).map((r) => [
    r.id,
    r.status,
    r.pendingApprovals,
  ]);
  out.orgBReadsOrgAList = yield* b.OrgCases.get(OrgId.make("org_a")).pipe(
    Effect.as("allowed"),
    Effect.catch((e) => Effect.succeed((e as any)._tag)),
  );
  out.memberReadsOrgList = yield* m.OrgCases.get(OrgId.make("org_a")).pipe(
    Effect.as("allowed"),
    Effect.catch((e) => Effect.succeed((e as any)._tag)),
  );
  out.memberAgentList = Object.keys(
    (yield* m.AgentCases.get(agentKey("org_a", "agent_1")))?.rows ?? {},
  );
  out.memberOtherAgentList = yield* m.AgentCases.get(
    agentKey("org_a", "agent_2"),
  ).pipe(
    Effect.as("allowed"),
    Effect.catch((e) => Effect.succeed((e as any)._tag)),
  );
  const history = yield* a.CaseHistory.list(c1, { take: 20 });
  out.history = history.entries.map(
    ({ event, envelope }) => `#${envelope.seq} ${event._tag}`,
  );
  return out;
});

Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(Live))).then(
  (r) => console.log(JSON.stringify(r, null, 2)),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
