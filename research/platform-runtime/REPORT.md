# The case runtime from scratch: Alchemy AI, our own wrapper on pi-durable, or agents' PiHarness

PLAT-232, 2026-12-04. This is research plus a spike on the scratch branch `research/platform-runtime` of preprocess/preprocess. It has no PR and is not merged.

I read no production data, used no Cloudflare account, signed up for nothing and used no API key. Nothing ran against E2B or a real model. The spike's model is pi-ai's scripted faux provider. Its sandbox is a mock of the E2B SDK that adds latency to each call (`spike/src/mock-e2b.ts`). Each claim below cites a source. A claim I did not run or read is marked **unverified**.

The options:

- **(a)** Alchemy AI: `@alchemy.run/ai` and `@alchemy.run/pi` 2.0.0-beta.88, with `@alchemy.run/e2b`.
- **(b)** Our own thin wrapper: one Durable Object per case running `@earendil-works/pi-durable` 1.8.0 directly, with E2B as pi's execution environment. The spike under `spike/` builds this.
- **(c)** What `apps/runtime` runs today: agents@0.34.1 `PiHarness` over pi-durable 1.6.1.

## Verdict

**Build (b).** Run one Durable Object per case on pi-durable 1.8.0 directly, with our own E2B environment and nothing between us and pi. The central caveat is that every number below comes from local workerd with a mocked E2B and a scripted model, so the numbers compare designs; they don't predict production.

The case comes down to three things:

1. **One transaction for everything a case is.** Pi's `commit(tx)` and `admit(tx, draft)` store our case state, an admitted input and a case event together or not at all. A spike test throws inside such a commit and finds all three rolled back (`spike/test/case.test.ts`, "commits case state, an admitted input and an event together or not at all"). (a) and (c) can reach the same calls only around their own interfaces (see the table).
2. **E2B cost per run.** Pi asks the host for an environment on every generation and every tool call. The spike's 6-tool invoice run asked 12 times. (b) hands back one lazy environment per case. Under the same mocked E2B latency, a run took **1.05 s and 14 E2B round trips**. Building an environment per request, which is what Alchemy beta.88 does, took **2.80 s and 48 round trips** (p50 of 10 runs each).
3. **What we depend on.** (b) depends on pi-durable, which is fixed anyway, and the `e2b` SDK. (a) adds a beta that pins pi 1.5.0 while pi is at 1.8.0. Pi renamed `submit(tx, draft)` to `admit(tx, draft)` between those versions. (c) adds agents, whose `PiHarness` wraps pi. And (c) today runs Cloudflare Sandbox, not E2B.

The wrapper is small. `spike/src/case.ts` (487 lines) holds the case object, the platform tools, stopWhen and the case's tools. `spike/src/sandbox.ts` (348 lines) is pi's `ExecutionEnv` over E2B. The rest is pi.

## Options against the platform's goals

| Goal | (a) Alchemy AI beta.88 | (b) Our wrapper on pi-durable 1.8.0 | (c) agents PiHarness (today) |
|---|---|---|---|
| Case state, transcript, answers, events and thread in one DO, committed in one SQLite transaction | Possible through `Pi.Harness`, which the docs expose for "everything Pi has beyond processes" (alchemy ai-pi.md l.78). On pi 1.5.0 the call is `submit(tx, draft)` (pi-durable 1.5.0 README l.544). Not tried: **unverified** | Yes, tested: the rollback probe (`spike/src/case.ts` l.434-454) plus `start()`, which stores the case, configures the run, admits the first input and appends `case.started` in one commit (l.357-380) | Only by going around it. `PiHarness.pi()` returns the raw harness (agents dist/harness/pi/index.js l.284). But its own submit path schedules the wake job first, and its docs warn that raw calls skip that (l.277) |
| Sandbox is E2B | Yes (`@alchemy.run/ai/E2B`) | Yes, behind `SandboxApi` (`spike/src/sandbox.ts`); mocked here | **No.** `apps/runtime/package.json` depends on `@cloudflare/sandbox` 1.0.3, and `apps/runtime/src` has no E2B import |
| E2B cost per pi request | `makeEnvFor` opens the sandbox on every env build: `list` + `connect` (alchemy-ai E2B/index.ts l.47-53). `connect` returns a new handle (alchemy-e2b CreateSandboxHttp.ts l.100), so the `installed` WeakSet keyed by handle (alchemy-pi Sandbox.ts l.88) misses and the pi-env install runs again | One lazy environment per case: no E2B call until a tool needs the sandbox, then create or connect once (`spike/src/sandbox.ts` l.131-153) | Not measured (it runs Cloudflare Sandbox) |
| Per-case tools from the case's manifest, with replay policy | Through an in-process MCP shim (prior report, `research/alchemy-ai-runtime`). The tools never become Alchemy tools | Plain `defineTool` per manifest entry with `replay` and the task id as idempotency key (`spike/src/case.ts` l.223-243) | Same as (b) (`apps/runtime/src/case-runtime.ts` l.1428-1440) |
| Turn limit 100 or none, stopWhen in code, chat after the run | Turn limit yes (alchemy-pi Harness.ts l.161, l.941-950). stopWhen through a pi hook: **unverified** that Alchemy passes extensions with hooks through | Yes, all tested: `maxTurns` through `configure` (l.365-370), stopWhen as an `afterTools` hook (l.211-218), messages by author during and after a run (l.383-395) | Yes today (`case-runtime.ts` l.1682-1683, l.1734) |
| Crash resume | Alarm-driven; proved by the prior spike | Tested: an aborted object resumes from its alarm. A replay-safe tool reruns with the same idempotency key; a replay-unsafe one is not rerun and returns an error | Lifecycle job on the alarm (`case-runtime.ts` l.2182) |
| An E2B outage | **Unverified** | Tested: only the tool call that needed the sandbox fails; the run finishes | n/a (no E2B) |
| pi-durable upgrades | We wait for Alchemy. It pins pi 1.5.0 (alchemy-pi package.json l.58-61) while pi shipped 6 releases in 30 days | We upgrade when we choose. Our surface is `Harness.open`, `commit`, `admit`, `configure`, the `define*` calls, `hook` and the `ExecutionEnv` interface | We wait for agents. It peer-depends on pi ~1.6.1 |
| Release churn (npm, read 2026-12-04) | alchemy: 12 releases in 90 days, 3 in 30. @alchemy.run/ai: 3 releases in total, 2 in 30 days, still beta | pi-durable: 24 in 90 days, 6 in 30. e2b: 24 in 90 days, 6 in 30 | agents: 15 in 90 days, 2 in 30 |
| Code we own | Our process layer and shims, on top of 5,435 lines of `@alchemy.run/ai` src we depend on | 835 lines (`case.ts` + `sandbox.ts`); the mock and the tests are another 740 | `apps/runtime/src` is 6,401 lines (`case-runtime.ts` 2,480). It does much more than the spike, so this is not a like-for-like count |
| Testing | `alchemy dev` (prior spike) | vitest in workerd (`@cloudflare/vitest-plugin`), as AGENTS.md requires. 11 tests run in about 1.1 s | Same as (b) (`apps/runtime/test`) |
| Self-hosted E2B | `@alchemy.run/e2b` takes a domain (CreateSandboxHttp.ts l.100) | The `e2b` SDK reads `E2B_DOMAIN` (e2b 2.67.1 index.d.ts l.4694; `E2B_API_URL` is deprecated, l.4702) | n/a |
| Egress allow list | E2B's `allowOut`/`denyOut` in every option (e2b index.d.ts l.3837-3842: CIDR, IP or domain, with wildcards) | Same | Today an outbound Worker enforces the SDK's `network` hosts (`packages/sdk/src/index.ts` l.138, `apps/runtime/src/outbound.ts`). That path does not exist for E2B |

## Q1: Is Alchemy AI being used as it is meant to be?

No. We would use it as a wrapper. Alchemy AI is built for a team that declares its own agentic processes in code and deploys them with its infrastructure "as one type-checked program" (alchemy ai-what-is-alchemy-ai.md l.3). A process is a class whose prose is fixed in code. Mentioning a tool or model in that prose grants it and makes the program require its Layer, and leaving one out fails the compile (ai-processes.md l.6, l.41). Under the heading "A process has no inputs", the docs say "the prose is the same for every session and what one session works on is its first message" (ai-processes.md l.60-62).

Our customers' agents are data that arrives at run time: an `AgentDefinition` with instructions, a model, tools whose `run` is customer code, `maxTurns`, a schema, sandbox settings and network hosts (`packages/sdk/src/index.ts` l.123-160). Field by field it maps onto a process: instructions to prose, tools to `AI.Tool`s, model to a model class. But the mapping would have to happen when we deploy our Worker, and the customer's agent does not exist then. Each new agent deployment would mean a recompile and redeploy of our stack, including every self-hosted install. So in practice we would run one generic process. Its tools would come through an MCP shim and its models through Layers that resolve the organization at open. What we'd keep is Pi plus the E2B Layer. That is (b) with a beta in between, and with an environment built on every pi request.

Building an `AI.Process` class at run time from a stored definition is **unverified**. The docs only show module-scope classes.

## Q2: What the spike measured

Every number here is a local workerd measurement, meant only for comparing designs. They ran on a 4-CPU x86_64 AMD EPYC machine with 15 GB RAM, under node v24.22.3, wrangler 4.114.0 and @cloudflare/vitest-plugin 1.9.0. Times are wall time measured from the test and include the RPC to the object. The suite is `BENCH=1 BENCH_BURST=10000 npx vitest run test/bench.test.ts`. It passed 5/5 in 272 s.

| Measurement | Runs | p50 | p95 | Max | Notes |
|---|---|---|---|---|---|
| Append one case event, one commit each, 20 / 100 / 300 events | 20 / 100 / 300 | 2 / 2 / 2 ms | 3 / 3 / 2 ms | 3 / 4 / 14 ms | Last 10% of 300: p50 1 ms. One batched call: 0.4–0.69 ms per commit. DB 135–221 KB |
| Write the whole answer document, 50 / 500 / 2,000 fields (1.5 / 16 / 68 KB JSON) | 20 each | 2 / 2 / 5 ms | 2 / 3 / 6 ms | 2 / 3 / 8 ms | |
| Update one answer field | 100 each | 2 / 2 / 3 ms | 2 / 3 / 6 ms | 5 / 5 / 9 ms | The doc checkpoints every 32 deltas (`case.ts` l.79-85) |
| Read the answer document | 20 each | 1 / 1 / 1 ms | 1 / 1 / 2 ms | 1 / 2 / 2 ms | |
| Open a case cold after eviction (20 events + 50 fields; 300 events + 2,000 fields) | 20 each | 4 / 4 ms | 5 / 6 ms | 5 / 8 ms | Then a warm `view()` of up to 1,000 entries: p50 2 / 3 ms, p95 2 / 5 ms. DB 127 / 233 KB |
| Invoice run (6 tool calls, stops on a valid answer), one env per case | 10 | 1,050 ms | 1,083 ms | 1,083 ms | 14 E2B round trips, 12 env builds |
| The same run, one env per pi request (Alchemy's pattern) | 10 | 2,799 ms | 2,820 ms | 2,820 ms | 48 E2B round trips, 12 env builds |
| Burst: 10,000 new cases, 200 at a time, evicted every 1,000 | 10,000 | start 2,162 ms; to settled 4,084 ms | 3,674 ms; 5,345 ms | 4,844 ms; 6,026 ms | 228 s wall (15.1 s of it evicting), 2,630 cases/min, no failures |

**How to read the E2B rows.** The mock charges 50 ms per round trip and 264 ms to create a sandbox. The 264 ms is E2B's median create-to-first-command over 300 starts, measured by Lizard on 12 Oct 2026 (lizard.build, read 2026-12-04). The mock's `resumeMs` of 1,000 ms has **no source**; I found no published E2B resume latency. Neither invoice run resumes a sandbox, so it does not affect those two rows. It only applies in the crash-resume tests. Per-build mode charges 3 round trips per build: `list`, `connect` and the install check (`spike/src/case.ts` l.329-339). Alchemy's `makeEnvFor` also opens a daemon stream and may ask for the home directory (alchemy-pi Sandbox.ts l.87-125), so 3 is a floor. The 12 env builds per run match pi's call sites: one per generation (pi-durable 1.8.0 dist/harness/generation.js l.76) and one per tool call (tool.js l.382, l.678), both through `buildEnv` (harness.js l.131, l.171).

**How to read the burst.** One workerd process on 4 CPUs ran all 10,000 objects. The start latency is that process's queue under 200 concurrent starts. It is not a Cloudflare limit, because production spreads objects across machines. Each case cost about 23 ms of that one process end to end: open pi, start the case, run one scripted turn, settle (228 s / 10,000; derived, not measured per case). workerd RSS went from 228 MiB before the burst to about 890 MiB within 45 s. It stayed between 886 and 920 MiB through the remaining nine waves (peak sample 942,624 KiB; sampled every 5 s with `ps`). So memory followed the 1,000 live objects of a wave, not the total.

**What the 11 functional tests prove** (`spike/test/case.test.ts`, passing; the suite runs in about 1.1 s):

- A case reaches a valid answer at `/workspace/answer.json`. The first `answer_validate` fails on `/total` and the second passes, and stopWhen ends the run with no seventh model call.
- A case that never touches the sandbox makes no E2B call.
- The case's files are read-only.
- The turn limit ends a run as `unanswered` with `turn_limit`.
- `decide` records a decision and stopWhen `decided` stops the run.
- A second person chats in the thread after the run, and the entries keep each author.
- A person's steer during a run is taken.
- The rollback probe passes.
- An E2B outage fails only the sandbox tool call.
- Crash resume works from the alarm for both a replay-safe and a replay-unsafe tool.

## Q4: Model routing

pi-ai 1.8.0's catalog has all three models (`dist/providers/data/*.json`; each file is one line, so I cite keys):

| Model | Where | Catalog key | API | Catalog price (USD per MTok in / out / cache read) |
|---|---|---|---|---|
| Kimi K3.1 Pro | Baseten | `baseten.json` → `chat:moonshotai/Kimi-K3.1-Pro` | openai-completions at `https://inference.baseten.co/v1` | 2 / 10 / 0.2 |
| DeepSeek V4.1 Flash | Baseten | `baseten.json` → `chat:deepseek-ai/DeepSeek-V4.1-Flash-1017` | same | 0.3 / 1.2 / 0.007 |
| DeepSeek V4.1 Flash | Workers AI | `cloudflare-workers-ai.json` → `chat:@cf/deepseek-ai/deepseek-v4.1-flash-1017` | openai-completions at `api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1` | 0.3 / 1.2 / 0.006 |
| Qwen 3.8 27B | Workers AI | `cloudflare-workers-ai.json` → `chat:@cf/qwen/qwen3.8-27b` | same | 0.45 / 3.2 / 0.05 |

- **(b)** Each case object builds its own `createModels()` when it opens (`spike/src/case.ts` l.272-273). An organization's dedicated Baseten deployment is a `setProvider` call (pi-ai models.d.ts l.210) with that endpoint's `baseUrl` and `headers` (`CreateProviderOptions`, l.222-245), keeping the catalog's compat settings. Pi records `usage` on every assistant message (pi-ai types.d.ts l.303), and we apply our own prices to it (`packages/models/src/prices.ts` exists today). Not run against a real endpoint: **unverified**.
- **(c)** This is what today's runtime does. The harness factory loads the organization's endpoints and opens pi-ai models (`apps/runtime/src/case-runtime.ts` l.1424-1427 and l.1473, `apps/runtime/src/models.ts` l.168). It works the same as (b) because both sit on pi-ai.
- **(a)** A model is an Effect AI `LanguageModel` Layer bound to a model class (alchemy ai-models.md l.20-24, l.142-144). `buildModels` turns each one into a pi provider when the object opens (alchemy-pi Harness.ts l.557, l.735). So a per-organization endpoint needs a Layer that resolves the organization at open, and requests go through `@effect/ai-openai` instead of pi-ai's own Baseten and Workers AI adapters. Both points are **unverified**.

## What (b) gives the product

- **One object per case holds everything.** The transcript, the case state, the answer document, case events and the people's thread all sit in one SQLite database (127–233 KB in these runs). Every write commits together with the pi work it belongs to. There is no second store to reconcile, and the case's history is the object's history.
- **Chip's runtime, as configuration.** The turn limit defaults to 100 and can be off (`maxTurns: null`). stopWhen is code. The answer is a file that schema tools validate. Case files are read-only. People talk in the thread during and after a run. We add no time limits or output caps.
- **E2B only when needed.** The sandbox starts on the first tool that needs it, the object remembers its id in the same commit path, and a later run reconnects. One E2B outage costs one tool call.
- **Upgrades on our schedule.** We take a pi release when we want it. Nobody else's beta decides when.

## Risks and what the spike does not prove

- **No real E2B and no real model.** The mock gives one round trip per `commands.run`. The real SDK streams over a connection, so per-command cost may differ. Model latency is zero unless a test sets it.
- **Read-only files.** The spike runs `chmod -R a-w /workspace/files` (`spike/src/sandbox.ts` l.148), and the mock treats that as final. On real E2B the sandbox user could `chmod` the files back if it owns them, so the files need another owner (for example root) or a read-only mount: **unverified**.
- **Our `ExecutionEnv` is ours to maintain.** `spike/src/sandbox.ts` implements pi's file and shell interface on E2B's SDK. It does not support `watch` (l.287-289). Alchemy instead runs pi's own `pi-env` daemon in the sandbox (alchemy-pi Sandbox.ts l.87-125), which keeps full fidelity but costs the install and a stream. If pi's `ExecutionEnv` changes, we update 348 lines.
- **pi-durable moves fast** (6 releases in 30 days). (b) has the smallest surface on it, but we do own the upgrades.
- **Local workerd is not Cloudflare.** Durable Object placement, cold-start cost on real machines and SQLite I/O in production were not measured.

## Open questions for Chip

These need a product decision. I have not picked defaults.

1. **E2B pause mode for an idle case.** A memory snapshot is E2B's default; filesystem only is the alternative (docs.e2b.dev/sandbox/persistence, read 2026-12-04). This trades resume time against storage cost.
2. **A replay-unsafe tool cut off by a crash.** The spike does what pi does by default: the call is not rerun, and the model sees an error. Should a person be asked instead?
3. **Egress syntax.** The SDK's `network` hosts use the outbound Worker's pattern syntax. E2B's `allowOut` takes CIDRs, IPs and domains with `*.` wildcards. Do they match well enough to map one to the other, or does the SDK change?
4. **Sandbox idle timeout.** The SDK has `idleTimeoutMinutes` (`packages/sdk/src/index.ts`). E2B needs a timeout on create. The spike's mock pauses after `idlePauseMs` only in tests. Who sets the default?

## How to run the spike

```sh
cd research/platform-runtime/spike
pnpm install --ignore-workspace
npx tsc --noEmit -p . && npx vitest run                  # 11 tests; bench excluded
BENCH=1 BENCH_BURST=10000 npx vitest run test/bench.test.ts   # prints BENCH {json} lines
```

## Sources

- pi-durable 1.8.0 (npm tarball): README Busy Conversations l.633, `admit(tx, draft)` l.648, Your Own State l.976, Storage l.1023. dist/harness/generation.js l.76; tool.js l.382, l.678; harness.js l.131, l.171; storage/sqlite/storage.js l.90 ("Commit `batches` in one SQL transaction").
- chord 1.8.0 dist/sqlite/cloudflare.js l.127-135: `transaction()` wraps `storage.transaction`, which commits on resolve and rolls back on reject.
- pi-durable 1.5.0 (npm tarball): README l.544 `submit(tx, draft)`; dist/harness/submissions.d.ts l.22.
- pi-ai 1.8.0: dist/providers/data/baseten.json, dist/providers/data/cloudflare-workers-ai.json; dist/models.d.ts l.210, l.222-245; dist/types.d.ts l.303.
- @alchemy.run/pi 2.0.0-beta.88: package.json l.3, l.58-61; src/Harness.ts l.161, l.503, l.557, l.735-770, l.941-950; src/Sandbox.ts l.87-125.
- @alchemy.run/ai 2.0.0-beta.88: src/E2B/index.ts l.38-70; src/Tool.ts l.10-34 (a tool handler gets `conversationId` and `callId`, l.20-21).
- @alchemy.run/e2b 2.0.0-beta.88: src/CreateSandboxHttp.ts l.93, l.95-100.
- Alchemy AI docs (alchemy.run/ai, read 2026-12-04): processes, what-is-alchemy-ai, pi, models.
- agents 0.34.1: dist/harness/pi/index.js l.15-17 (store prefix), l.110-129 (what PiHarness owns), l.277, l.284 (`pi()`), l.546 (`harness({...})`).
- e2b 2.67.1: dist/index.d.ts l.3499-3503 (auto-pause and autoResume), l.3837-3842 (`allowOut`/`denyOut`), l.4694, l.4702.
- preprocess/preprocess at 58ed096: `apps/runtime/package.json`; `apps/runtime/src/case-runtime.ts` l.29, l.1420-1440, l.1682, l.1734, l.2182; `apps/runtime/src/models.ts` l.168; `packages/sdk/src/index.ts` l.123-160.
- npm release history for agents, @earendil-works/pi-durable, alchemy, @alchemy.run/ai and e2b (registry.npmjs.org, read 2026-12-04).
- Lizard, "E2B vs Daytona vs Modal" (https://lizard.build/blog/e2b-vs-daytona-vs-modal, read 2026-12-04): E2B median create-to-first-command 264 ms over 300 starts, 12 Oct 2026.
- E2B docs, sandbox persistence (https://docs.e2b.dev/sandbox/persistence, read 2026-12-04).
- Prior research: `research/alchemy-ai-runtime` branch, "Alchemy AI as our case runtime" (PLAT-229).
