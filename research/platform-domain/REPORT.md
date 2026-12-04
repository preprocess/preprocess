# Alchemy Domain as Preprocess's backend backbone

This is a research spike, run 2026-12-04 on branch `research/platform-domain`. It evaluates `@alchemy.run/domain@2.0.0-beta.88` the way its authors intend it to be used:

- an aggregate per case, agent and org
- views per entity
- projections into a store we own
- queries and Verify
- the generated HTTP, MCP and CLI surfaces

I compared that against a hand-rolled Durable Object (DO). Every number below comes from a local run on this branch. The local runtime is one `workerd` process per Worker, so the numbers compare designs; they don't predict production latency.

## Verdict

Don't make Domain the backbone. Of the three options, choose **modelling + Verify only**:

1. Write the rule-heavy aggregates (cases, answers, approvals) as Domain definitions.
2. Check them with Verify in CI.
3. Run their own `decide` and `evolve` inside our Durable Objects through `Aggregate.predict`.
4. Pin the version, and let Domain store, deliver and serve nothing.

One condition decides between that and **nothing**. Every Domain definition is Effect 4 code. Preprocess has no Effect today: no package in `apps/*` or `packages/*` depends on `effect`. Domain also pins `effect ~4.2.0` as a peer dependency. If the team won't take Effect into the runtime for the case rules, choose nothing and cover the rules with our own tests.

Hosting everything on Domain fails our speed goal and costs too much to maintain:

- **CPU.** A Domain command costs 46 ms of `workerd` CPU, against 3.8 ms hand-rolled. Opening a case costs 90 ms, against 5.3 ms.
- **Storage.** A 2,000-event case takes 12.0 MB, against 0.55 MB.
- **Rebuilds.** Rebuilding a projection, which is the documented way to refill a list table, hung the local Domain worker. After 13 minutes no rows had come back.
- **Release churn.** Three of the last four releases broke the Domain API, and two of them migrated DO storage automatically on deploy.
- **Bus factor.** One maintainer wrote about 91% of the recent code.
- **Generated surfaces.** By Domain's own docs, the generated MCP and HTTP surfaces aren't a `/v1` contract.

Running the verified Case aggregate inside our own object costs 6.0 ms of CPU per command and 0.63 MB per 2,000-event case. That is close to hand-rolled, and it keeps Verify.

## The three options

| | All of it | Modelling + Verify only | Nothing |
|---|---|---|---|
| What runs | Domain's Cloudflare host owns one DO class for the model (`Platform.Domain`). That class holds the aggregates, views, projections and streams, and Domain generates the Api, MCP and CLI | Our DO (it could be `CaseRuntime`) stores the events and state. Domain's `Case.predict` decides each command, and we write the list row | Our DO decides, stores and writes the list row |
| CPU per command, back to back (`workerd`) | 46 ms | 6.0 ms | 3.8 ms |
| CPU per opened case, burst | 90.4 ms | 7.8 ms | 5.3 ms |
| Logical storage, 2,000-event case | 12.04 MB | 0.63 MB | 0.55 MB |
| Rebuilding the list table | Projection version bump; hung locally (see below) | Our own replay from our events | Our own replay from our events |
| Rule checking | Verify | Verify | Our own tests |
| Runtime dependency | Domain host + Effect 4 + Alchemy Cloudflare | Domain definitions + Effect 4 (Worker bundle 184 KB, 52 KB gzip) | None |
| Exposure to Domain churn | Every release (API, DO storage migrations) | Definition API only, on our schedule (pinned) | None |
| Live lists, deletes, `/v1` | Domain views and rewrites, plus our own projection, sync and contract | Our existing design (doc 11) | Our existing design (doc 11) |

## Measurements

**Setup.**

- Machine: 4 vCPU AMD EPYC x86_64 with 15 GB RAM (`/proc/cpuinfo`, `free`).
- Software: bun 1.4.4, node 24.22.3 and workerd 1.20261117.1, under `alchemy dev` (alchemy 2.0.0-beta.88, effect 4.2.0).
- Both Workers ran in one `alchemy dev` session, each in its own `workerd` process: Domain on :1337 and the baseline on :1338.
- Both write their list rows to the same local D1 `cases` table. In the spike, D1 stands in for "a store we own"; the product keeps cases in Postgres (`AGENTS.md`, `docs/design/11-live-sync.md`).
- Latency is p50 / p95 in ms over the number of calls shown.
- "CPU" is the change in user + system time of every `workerd` process over a phase (`/proc/<pid>/stat`), divided by the number of calls. It includes asynchronous fan-out that finishes after the reply.
- Each figure comes from one run unless the text says otherwise.

The three implementations share one command mix and one set of rules. The commands are open, post message, propose / enter / confirm an answer, request / decide an approval, and change status. The rules are that an agent can't change a person's answer, only an editor decides an approval, and a closed case stays closed.

- **Domain** (`server/Worker.ts`, `src/**`):
  - `Case`, `Agent` and `Org` aggregates
  - `CaseDetail` and `CaseThread` views
  - `CaseIndex` (to D1) and `CaseFeed` projections
  - the `AgentCaseFeed` stream
  - the `CasesList`, `Inbox` and `CaseCounts` queries
  - the `DeleteCase` rewrite
- **Hand-rolled** (`baseline/worker.ts`, `/cases/*`): one `CaseObject` DO per case, with SQLite tables `events` and `state`. It upserts the list row in `waitUntil`.
- **Modelled** (`baseline/worker.ts` `/modelled/*`, `baseline/modelled.ts`): the same DO, but every command goes through `Case.predict` on the verified Domain aggregate. It stores the encoded state and the events in `mstate` and `mevents`.

### Writes, one command at a time (60 calls per phase)

Sources: `results/probe/{domain,baseline,modelled}.json`, produced by `bench/probe.ts` and `bench/probe-baseline.ts`.

| | Domain | Modelled | Hand-rolled |
|---|---|---|---|
| PostMessage back to back | 57.28 / 72.41, CPU 46.0 | 4.11 / 6.57, CPU 6.0 | 3.15 / 5.79, CPU 3.8 |
| PostMessage 300 ms apart | 10.46 / 13.27, CPU 48.5 | 5.38 / 6.30, CPU 6.7 | 5.02 / 5.67, CPU 6.5 |
| Read the case (Domain `CaseDetail.get`; others a thread page) | 4.53 / 5.67, CPU 4.5 | 1.96 / 3.32, CPU 1.8 | 1.36 / 3.37, CPU 1.2 |
| Worker route + one D1 read (control) | 2.46 / 5.38, CPU 2.5 | 3.15 / 5.72, CPU 3.2 | 2.25 / 3.60, CPU 2.2 |

For the two DO variants, the "300 ms apart" CPU includes idle `workerd` time, so the back-to-back figure is the cleaner per-command cost. For hand-rolled, I repeated the probe once. The first run gave 3.57 / 4.88 at CPU 4.7 back to back, and a p50 of 5.09 at CPU 6.5 spaced.

Domain's back-to-back latency is high because the previous command's fan-out still occupies the single local CPU. Spaced out, it drops to 10.5 ms p50, but each command still uses about 47 ms of CPU in total.

Running the same `decide` and `evolve` in process through `Case.predict` costs 0.01 / 0.02 ms per command over 1,900 commands, all accepted (bun, `results/predict/predict-2000.json`, `bench/predict.ts`). So the cost isn't the aggregate logic. It's the hosting: storing events, receipts and outbox, then delivering each event to two views, two projections, a stream and the directory. In production those objects run on other machines, so the latency would spread out, but the CPU and the rows written would stay the same.

### Writes, one case driven to N events (sequential)

Sources:

- Domain, first session: `results/storage/storage-{300,2000}.json`
- Domain, rerun in the same session as the others: `results/baseline/domain-{300,2000}.json`
- Modelled: `results/baseline/modelled-*.json`
- Hand-rolled: `results/baseline/baseline-*.json`

PostMessage p50 / p95 in ms:

| Events | Domain | Domain (rerun) | Modelled | Hand-rolled |
|---|---|---|---|---|
| 300 (n=270) | 30.87 / 45.48 | 36.57 / 69.75 | 2.61 / 4.07 | 2.39 / 3.62 |
| 2,000 (n=1,800–1,803) | 36.02 / 57.02 | 37.95 / 57.24 | 1.79 / 3.71 | 1.57 / 3.44 |

On all three, latency barely changes as the log grows. The Domain views caught up 29.8–48.5 ms after the last command (`viewWaitMs`). The hand-rolled and modelled list rows were in D1 3.8–6.8 ms after it (`rowWaitMs`).

### Burst: open N cases at concurrency 50

Source: `results/burst/*.json`, `bench/burst.ts`.

| | Domain, 2,000 | Modelled, 2,000 | Hand-rolled, 2,000 | Hand-rolled, 10,000 |
|---|---|---|---|---|
| Cases per second | 8 | 106 | 153 | 128 |
| Latency p50 / p95 | 6,310 / 7,208 | 475 / 570 | 322 / 489 | 386 / 567 |
| List rows complete after the last command | 8,613 ms | 13 ms | 362 ms | 26 ms |
| CPU per case | 90.4 ms | 7.8 ms | 5.3 ms | 6.1 ms |
| Failed | 0 | 0 | 0 | 0 |

Locally every variant is CPU-bound on one `workerd` thread, so cases per second is just CPU per case seen from the other side. I stopped the Domain 10,000-case run after 127 cases: at 8 per second it would have taken about 21 minutes. So there is no Domain result at 10,000.

The Domain projection lag may be inflated by a bug that only affects `alchemy dev` in beta.88: the first event to a new projection key took 14–30 s (alchemy#4029). It is fixed on main by #4056, which isn't released yet (`MATURITY.md`).

### Storage per case

Sources: `results/storage/diff-{50,300,2000}.json`, produced by `bench/snap.py` and `bench/diff.py`.

- Domain bytes are the logical bytes a run added to the DO SQLite files, counted as `length(key) + length(value)`.
- Hand-rolled and modelled bytes are the logical bytes of their event rows.
- The "file" figure is the object's SQLite file size.

| Events | Domain total | Domain events only | Ratio | Modelled | Hand-rolled |
|---|---|---|---|---|---|
| 50 | 237,135 B | 29,367 B (587 B/event) | 8.1× | 15,707 B (file 40,960) | 13,687 B (file 28,672) |
| 300 | 1,477,586 B | 177,003 B (590 B/event) | 8.3× | 94,203 B (file 122,880) | 82,123 B (file 98,304) |
| 2,000 | 12,043,807 B | 1,186,138 B (593 B/event) | 10.2× | 629,769 B (file 684,032) | 548,877 B (file 585,728) |

Where the 12.0 MB at 2,000 events goes:

- **Views: 9.02 MB.**
  - `CaseDetail`: 6.23 MB, of which 4.68 MB is `entry:` rows and 1.54 MB is the `in:` input log.
  - `CaseThread`: 2.79 MB.
- **Aggregate: 1.56 MB.** Events take 1.19 MB, receipts 0.21 MB and `aged:` retention keys 0.16 MB.
- **`AgentCaseFeed` stream: 1.47 MB.**
- **Directory and projection bookkeeping: about 1 KB.**

A view key writes an `entry:` row with the view's whole state for every change. It also writes an input log of every delivery, plus a snapshot (`DurableObjects.ts:2465–2477`). `CaseDetail`'s bytes per entry grew from 1,032 to 1,259 to 2,341 at 50, 300 and 2,000 events, because its state grows. So its storage grows faster than its event count. This is open issue alchemy#3811, which has no maintainer response (`MATURITY.md`). I kept `CaseThread`'s state to three fields, so it stays linear.

### List queries (the store we own)

Source: `results/lists/lists-{10k,100k}.json` (`bench/lists.ts`). Each query ran 30 times and fetched the first page of 50 rows; the numbers are p50 / p95 in ms. The rows were seeded straight into D1 with `/admin/seed`, not through commands, so this times D1 alone and would be the same under every option.

| Query | 10,000 cases | 100,000 cases |
|---|---|---|
| Owner: all cases | 5.76 / 8.64 | 4.70 / 8.40 |
| Owner: one status | 7.65 / 9.77 | 4.42 / 8.70 |
| Owner: one agent | 7.63 / 11.33 | 7.52 / 10.96 |
| Member with 3 agents | 7.25 / 8.88 | 5.87 / 8.02 |
| Member: one status | 8.00 / 8.58 | 8.19 / 9.67 |
| Member: inbox | 8.40 / 10.50 | 7.96 / 13.23 |
| Owner: counts by status | 5.19 / 7.89 | 11.11 / 20.24 |
| Member: counts by status | 7.46 / 9.28 | 11.16 / 22.76 |
| Owner: pages 1–20 by cursor (n=20) | 6.76 / 8.31 | 5.75 / 6.12 |

The 100,000-case org held 2,450,000 messages (`results/lists/count-100k.json`).

### Deleting

Domain uses the `DeleteCase` rewrite. Each time runs from the call until the views, the projection and the stream all reflected the delete (`results/delete/*.json`, `/admin/delete-case`, `/admin/delete-org`).

- **One case with 300 events.** The rewrite was accepted in 62 ms, and everything reflected it after 6.0 s.
- **One case with 2,000 events.** Accepted in 174 ms; everything reflected it after 33.5 s.
- **An org's 100 cases**, one event each, deleted 6 at a time. This took 7.3 s in total, 432 ms per case at p50, and left 0 rows in D1. The Org and Agent aggregates were not deleted.

I didn't time deletes for the hand-rolled or modelled variants. There, a delete is the object's `deleteAll()` plus one D1 statement.

### Rebuilding a projection

I made one attempt, and it didn't finish. The test went like this:

1. I bumped `CaseIndex` to `{ version: 2 }`. That is the documented way to make a projection "run again over the whole history" (`domain_projection.md:192`).
2. I deleted the burst org's 2,000 rows from D1 with `/admin/clear`.
3. I made one `CaseDetail.get` call. Locally, the first call starts the backfill (`domain_backfill.md:19`; the dev server logged "DomainBackfillRun updated (local)" at 05:16:49Z).
4. `bench/backfill.ts` then polled for the rows.

What I saw is in `results/backfill/caseindex-v2.json`:

- **No answer.** The first call never answered, and the client gave up with a `TimeoutError` after 361 s.
- **No rows.** At 05:26–05:30Z, 9 to 13.5 minutes after the reload, 0 of the 2,000 rows were back. I read that count straight from the local D1 SQLite file.
- **A busy process doing no I/O.** The Domain `workerd` process ran at 100–120% CPU. Between 05:27:38 and 05:30:15 it read and wrote 0 bytes (`/proc/<pid>/io`), and no Domain SQLite file changed in 10 minutes. It held 1,734 SQLite files open, and its RSS grew from 1.38 GB to 1.80 GB.
- **No requests served.** It answered nothing, not even a trivial admin route within 10–15 s. The baseline `workerd` answered in 13 ms.
- **History size.** The local store held 10,300 Domain object files (477 MB) from all the runs above. In events that is small: about 2,200 single-event cases, a few cases of 300 and 2,000 events, and the probes.

I don't know the cause. It could be a bug in the beta.88 local backfill path, or something in my setup, and I couldn't get a stack because `alchemy dev` starts `workerd` without an inspector. I didn't test the Cloudflare path. Domain's docs publish Cloudflare timings for a deploy that rebuilds a view: 13 s for 10,000 accounts (100,000 events), 58 s for 100,000 and 8 minutes for 1,000,000 (alchemy.run/domain/backfill, `domain_backfill.md:73`). I couldn't check them, because no Cloudflare account was in scope.

### Verify

Files: `test/Case.verify.test.ts`, `test/Careless.verify.test.ts`, `test/fixtures/CarelessCase.aggregate.ts`; logs in `results/verify/`.

- **The real Case aggregate.** It has 3 rules and 9 commands. All 3 rules (`AnAgentNeverChangesAPersonsAnswer`, `OnlyAnEditorDecidesAnApproval`, `AClosedCaseStaysClosed`) are **checked** "in every sequence of up to 3 commands on a new instance". They are **not proved**, because Prove tried collections of at most 2 items ("CurrentActor.agents was tried with up to 2 items"). The prover's reading agreed with the real code on 2,066 paths. Both tests passed in 100.3 s (`results/verify/case.log:5–26`).
- **A copy with two planted bugs.** One bug is a `ProposeAnswer` without the answer-lock check; the other is a `DecideApproval` that rejects only agents. Verify reported both: "AnAgentNeverChangesAPersonsAnswer breaks" and "OnlyAnEditorDecidesAnApproval breaks". For the second it printed the counterexample, a `viewer` deciding an approval. The test passed in 86.2 s (`results/verify/careless.log:12–13, 78–81, 94–98`).
- **Cost.** I had to rewrite the aggregate into the subset Verify proves:
  - records keyed by a dynamic string became `HashMap`, because the prover can't see into them (`domain_verifiable-code.md:552`);
  - counters became `Schema.Int`, because arithmetic on numbers that may not be whole isn't proved (`domain_verifying-models.md:861`);
  - helpers became small named functions.

  I didn't save the refusals from the first version. The check also adds 86–100 s of CI time per aggregate.
- **Maturity.** Nine open issues are bugs in Story, Verify and Prove: #3896, #3897, #3936–#3938, #3940, #3985, #3986 and #4019. They include hangs and false "not proved" results (`MATURITY.md`, "Newer Domain issues").

### What a Domain command does that the others don't

These features are real, and they are where the CPU and the bytes go:

- It returns a signed receipt.
- It deduplicates by command id. Receipts are kept 30 days by default (`DurableObjects.ts:370, 381`).
- It lists the instance in a directory, so consumers added later get its history.
- It feeds every consumer exactly once, in order.

Preprocess has no consumer today that is added after the fact and needs the directory. The list row and the sync pipe (doc 11) are written from the case's own state.

## What Domain would give the product, and where it falls short

- **Rules we can trust.** A hand-rolled DO gives us nothing like Verify. "An agent never changes a person's answer" and "only an editor decides an approval" are product promises. Verify checked them exhaustively to depth 3 and caught both planted bugs. The modelling-only option keeps this.
- **A generated `/v1` API.** Domain doesn't give us one. The docs call `toHttpApi` "a convenience for internal tools": it publishes the domain's own replies as they are, so a field one of them gains later is published too (`domain_http-api.md:8`). It also doesn't publish a read's `where` filter (`:157`). For a public API the docs say to write your own `HttpApi` with its own response schemas (`:159`). Our `/v1` is additive-only, with a 12-month deprecation policy (`CONTRIBUTING.md:17–21`), so we would write that contract by hand either way.
- **A generated MCP server.** Its docs list three limits that matter to us:
  - `tools/list` shows every tool to every client (`domain_mcp.md:149`).
  - Nothing asks a person before a dangerous write (`:151`).
  - A tool's result is the call's own reply, so fields added later reach the agent. For agents outside the organization the docs say to "write tools of your own" (`:153`).

  We need both per-caller tool lists and approvals that must come from a person, so we would build these ourselves.
- **A generated CLI.** It is generated from the same Api, so it inherits that Api's contract (`domain_cli.md`).
- **Live lists.** Domain views push updates live over WebSockets, one per key. Our list lives in a store we own, fed by a projection. We already have a per-org sync DO that feeds TanStack DB from Postgres, the source of truth (`docs/design/11-live-sync.md:1–40`). I didn't wire a Domain live list to a browser, so whether a projection or a stream could replace the sync DO is unverified.
- **Ending a session.** A live read stays open until its middleware's verdict expires (`domain_sessions.md:369`). A sign-out or an admin revocation doesn't end it (alchemy#3570, open).
- **Erasure.** Rewrites work, and they reach views, projections and streams. They don't reach what has left the model (`domain_rewrite.md:216`).
- **Audit chain.** It is unaffected either way. Doc 02 keeps audit rows in Postgres, and they survive a case delete (`docs/design/02-audit-chain.md`).
- **Fit with pi-durable.** `CaseRuntime` is one DO per org, agent and case (`apps/runtime/src/case-runtime.ts:238–244`). Domain's Cloudflare host puts every object of a model in its own single class (`Cloudflare/index.ts:327–328`), and I found no supported way to host an aggregate inside our class. So under the full option, every case change from the agent is a call into another object; I didn't time that hop on its own. Under modelling only, the events can sit in `CaseRuntime`'s own SQLite. I ran that variant in a separate `CaseObject`, not inside `CaseRuntime`.

## Risks

- **Release churn.** beta.84 to beta.88 came out over 40 days (`MATURITY.md`, "Releases"):
  - beta.85, beta.86 and beta.88 each broke the Domain API. The breaks included a command client signature change, a moved import path, aggregates no longer readable by clients, middleware order reversed, and command `target` removed.
  - beta.87 changed the live-read transport.
  - beta.85 and beta.88 ran automatic DO storage migrations on deploy: class renames, then a move of every object into one class per model.
  - beta.88 pinned `effect ~4.2.0`.

  Chip counts a beta that breaks often as a real cost, and this one does.
- **Bus factor of about 1.** One maintainer wrote about 91% of the lines added to `packages/domain` in the last 60 days (`MATURITY.md`, "Maintainers").
- **Hosting issues with no response** (these matter only for the full option):
  - #3811: the whole state is stored in every view entry. We measured this above.
  - #3714 and #3682: there is no safe DO point-in-time restore and no verbatim log restore.
  - #3870: `schedule` writes outside a transaction.
  - #3570: revoked sessions keep their live reads.
  - The local projection rebuild hung (above).
- **Modelling-only risks.**
  - The docs describe `Aggregate.predict` as a way to "show a command's outcome before the server answers" (`Aggregate.ts:647–656`). It runs the same `decisionOf` as the kernel (`Aggregate.ts:657–677`). Using it as our server's decide is a use the authors don't name, and a change to it would break us.
  - `decide` must stay synchronous, because a `decide` that suspends comes back `Unpredictable` (`Aggregate.ts:653–655`).
  - Every Domain upgrade means retesting our aggregates against its definition API.
  - The package brings `z3-solver` and `oxc-parser` as runtime dependencies (`package.json:76–77`). They weren't in the 184 KB modelled Worker bundle, but they install with the package.
- **Local numbers only.** I didn't measure CPU or latency on Cloudflare (no account in scope), so I have no dollar costs either.

## Open questions

1. Will the team take Effect 4 into `apps/runtime` for the case rules? The choice between modelling only and nothing turns on this.
2. Does Verify scale to our real case aggregate, with 15+ commands, tool calls and approvals with levels? The spike's aggregate had 9 commands, and the prover's two-item bound on collections is the limit to watch.
3. Why did the local projection rebuild hang, and does a rebuild on Cloudflare match the documented timings? This only matters if we revisit the full option.
4. Could a Domain projection or stream replace the per-org sync DO for live lists? Nothing here tested it.
5. What does the full option cost on Cloudflare per 1,000 commands? It's unmeasured, because it needs an account.

## Reproduce

```sh
cd research/platform-domain              # outside the pnpm workspace (apps/*, packages/*, infra)
npm install --legacy-peer-deps
npx tsc -p .
npx alchemy dev                          # Domain on :1337, baseline on :1338
bun bench/smoke.ts                       # end-to-end check
bun bench/probe.ts org_probe_$(date +%s) 60
bun bench/probe-baseline.ts org_b_$(date +%s) 60
KIND=modelled bun bench/probe-baseline.ts org_m_$(date +%s) 60
bench/run-storage.sh; bench/run-baseline.sh; bench/run-burst.sh; bench/run-lists.sh
bun bench/predict.ts 2000
bun bench/backfill.ts <org> <expected>   # after bumping CaseIndex's version and /admin/clear?org=
npx vitest run test/Case.verify.test.ts test/Careless.verify.test.ts
```

## Sources

- `@alchemy.run/domain@2.0.0-beta.88`, installed under `research/platform-domain/node_modules`:
  - `src/DurableObjects.ts:370, 381` (retention defaults) and `:2465–2477` (view `entry:`, `in:` and snapshot writes)
  - `src/Aggregate.ts:647–679` (`predict`, `decisionOf`)
  - `src/Backfill.ts:371–381` (backfill limits)
  - `src/Cloudflare/index.ts:327–328` (one class per model)
  - `package.json:76–77` (`oxc-parser`, `z3-solver`) and `:94` (`effect ~4.2.0`)
- Domain docs, mirrored from https://alchemy.run/llms.txt and fetched 2026-12-04:
  - https://alchemy.run/domain/backfill (`domain_backfill.md:19, 73`)
  - https://alchemy.run/domain/projection (`domain_projection.md:192`)
  - https://alchemy.run/domain/http-api (`domain_http-api.md:8, 157, 159`)
  - https://alchemy.run/domain/mcp (`domain_mcp.md:149–153`)
  - https://alchemy.run/domain/rewrite (`domain_rewrite.md:216`)
  - https://alchemy.run/domain/sessions (`domain_sessions.md:369`)
  - https://alchemy.run/domain/verifiable-code (`domain_verifiable-code.md:552`)
  - https://alchemy.run/domain/verifying-models (`domain_verifying-models.md:861`)
  - https://alchemy.run/domain/cli
  - https://alchemy.run/domain/optimistic-updates
- Maturity: `MATURITY.md` in this directory. It was compiled 2026-12-04 from npm, the alchemy-run/alchemy git history at tag `v2.0.0-beta.88` and `main@0a13b98f46fa`, and the GitHub API. Issue numbers refer to https://github.com/alchemy-run/alchemy/issues.
- This repository: `AGENTS.md`, `CONTRIBUTING.md:17–21`, `docs/design/11-live-sync.md:1–40`, `docs/design/02-audit-chain.md`, `apps/runtime/src/case-runtime.ts:238–244`, `pnpm-workspace.yaml`.
- Spike code and raw results: this directory (`src/`, `server/`, `baseline/`, `bench/`, `test/`, `results/`).
