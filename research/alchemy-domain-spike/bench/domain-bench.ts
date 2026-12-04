// Domain side of the comparison: the Cases model on local Durable Objects
// (`alchemy dev`, workerd), called over HTTP and WebSockets like a browser.
//   bun bench/domain-bench.ts http://localhost:1337 1000
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import { sessionClient, type Actor } from "../src/Actor.ts";
import { CasesApi } from "../src/CasesApi.api.ts";
import { CaseId, OrgId, UserId, agentKey } from "../src/ids.ts";

const [
  url = "http://localhost:1337",
  nArg = "1000",
  changesArg = "50",
  padArg = "0",
] = process.argv.slice(2);
/** Extra title bytes per case, to reach a large list state with fewer commands. */
const PAD = "x".repeat(Number(padArg));
const N = Number(nArg);
const CHANGES = Number(changesArg);
const org = OrgId.make(`org_${N}_${Date.now().toString(36)}`);
const owner: Actor = {
  _tag: "Member",
  orgId: org,
  userId: UserId.make("u_owner"),
  role: "owner",
  agents: [],
};
const member: Actor = {
  _tag: "Member",
  orgId: org,
  userId: UserId.make("u_member"),
  role: "member",
  agents: ["agent_1"],
};
const runtime: Actor = { _tag: "System", orgId: org, name: "case-runtime" };

const token = (actor: Actor) => btoa(JSON.stringify(actor));
const clientFor = (actor: Actor) =>
  CasesApi.client.pipe(
    Effect.provide(
      Layer.mergeAll(Domain.protocolWebSocket(url), sessionClient(actor)).pipe(
        Layer.provide(
          Layer.mergeAll(
            FetchHttpClient.layer,
            Layer.succeed(
              Socket.WebSocketConstructor,
              (socketUrl, options) =>
                new WebSocket(socketUrl, {
                  ...(options as object),
                  headers: { authorization: `Bearer ${token(actor)}` },
                } as any),
            ),
          ),
        ),
      ),
    ),
  );

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!.toFixed(
    1,
  );
};
const summary = (xs: number[]) => ({
  n: xs.length,
  p50: pct(xs, 50),
  p95: pct(xs, 95),
  max: +Math.max(...xs).toFixed(1),
});
const now = () => performance.now();
const caseId = (i: number) =>
  CaseId.make(`${org}_case_${String(i).padStart(6, "0")}`);

const program = Effect.gen(function* () {
  const out: Record<string, unknown> = { org, cases: N, titlePad: PAD.length };
  const rt = yield* clientFor(runtime);

  // Seed: N cases, alternating two agents, 64 commands in flight.
  const seeded = now();
  yield* Effect.forEach(
    Array.from({ length: N }, (_, i) => i),
    (i) =>
      rt.CreateCase({
        caseId: caseId(i),
        orgId: org,
        agentId: i % 2 === 0 ? "agent_1" : "agent_2",
        title: `Invoice ${i}${PAD}`,
        source: "api",
      }),
    { concurrency: 64, discard: true },
  );
  out.seedMs = Math.round(now() - seeded);
  const caught = now();
  const ownerClient = yield* clientFor(owner);
  while (
    Object.keys((yield* ownerClient.OrgCases.get(org))?.rows ?? {}).length < N
  )
    yield* Effect.sleep("100 millis");
  out.viewCaughtUpAfterSeedMs = Math.round(now() - caught);

  // First paint: a new client's snapshot of the org list (HTTP), and a watch's first frame (WebSocket).
  const snapshotMs: number[] = [];
  let bytes = 0;
  for (let i = 0; i < 10; i++) {
    const c = yield* clientFor(owner);
    const t = now();
    const snap = yield* c.OrgCases.snapshot(org);
    snapshotMs.push(now() - t);
    bytes = JSON.stringify(snap).length;
  }
  out.ownerSnapshot = {
    ...summary(snapshotMs),
    MiB: +(bytes / 2 ** 20).toFixed(2),
  };
  const watchFirstMs: number[] = [];
  for (let i = 0; i < 5; i++) {
    const c = yield* clientFor(owner);
    const t = now();
    yield* Stream.runHead(c.OrgCases.watch(org));
    watchFirstMs.push(now() - t);
  }
  out.ownerWatchFirstFrame = summary(watchFirstMs);
  const memberClient = yield* clientFor(member);
  const ms: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t = now();
    const s = yield* memberClient.AgentCases.snapshot(agentKey(org, "agent_1"));
    ms.push(now() - t);
    out.memberRows = Object.keys(s.state?.rows ?? {}).length;
  }
  out.memberSnapshot = summary(ms);

  // Update latency: follow the org list's row events from a snapshot cursor, change one case at a time.
  const { cursor } = yield* ownerClient.OrgCases.snapshot(org);
  const arrived = new Map<string, number>();
  yield* ownerClient.OrgCases.events(org, { after: cursor }).pipe(
    Stream.filter(Domain.Read.isEvent),
    Stream.runForEach(({ event }) =>
      Effect.sync(() => {
        if (event._tag === "CaseRowChanged")
          arrived.set(
            `${event.row.id}:${event.row.assigneeIds.join(",")}`,
            now(),
          );
      }),
    ),
    Effect.forkChild,
  );
  yield* Effect.sleep("500 millis");
  const commandMs: number[] = [];
  const eventMs: number[] = [];
  for (let i = 0; i < CHANGES; i++) {
    const id = caseId((i * 7919) % N);
    const who = UserId.make(`u_${i}`);
    const key = `${id}:${who}`;
    const t = now();
    yield* rt.AssignCase({ caseId: id, assigneeIds: [who] });
    commandMs.push(now() - t);
    while (!arrived.has(key)) yield* Effect.sleep("1 millis");
    eventMs.push(arrived.get(key)! - t);
    yield* Effect.sleep("50 millis");
  }
  out.commandRoundTrip = summary(commandMs);
  out.writeToListEvent = summary(eventMs);

  // The same through `watch`, which sends the whole state on every change.
  const watched = new Map<string, number>();
  let frameBytes = 0;
  yield* ownerClient.OrgCases.watch(org).pipe(
    Stream.runForEach(({ state }) =>
      Effect.sync(() => {
        frameBytes = JSON.stringify(state).length;
        for (const row of Object.values(state?.rows ?? {}))
          if (row.status === "running") watched.set(row.id, now());
      }),
    ),
    Effect.forkChild,
  );
  yield* Effect.sleep("1 second");
  const watchMs: number[] = [];
  for (let i = 0; i < Math.min(CHANGES, 20); i++) {
    const id = caseId((i * 104729 + 3) % N);
    const t = now();
    yield* rt.ChangeStatus({ caseId: id, to: "running" });
    while (!watched.has(id)) yield* Effect.sleep("1 millis");
    watchMs.push(watched.get(id)! - t);
    yield* Effect.sleep("50 millis");
  }
  out.writeToWatchFrame = {
    ...summary(watchMs),
    frameMiB: +(frameBytes / 2 ** 20).toFixed(2),
  };
  return out;
});

Effect.runPromise(program.pipe(Effect.scoped)).then(
  (r) => {
    console.log(JSON.stringify(r));
    process.exit(0);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
