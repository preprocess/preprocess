# Alchemy Domain vs our Postgres + sync layer

PRE-259 (parent PRE-254). Research and a throwaway spike, written 2026-12-04 by
PLAT-230. Branch `research/alchemy-domain-vs-sync` of preprocess/preprocess,
never to be merged, no PR. No production reads, no sign-ups, no Cloudflare
account used.

## Verdict

**No.** Not as the data layer, not as the sync layer for the whole platform, and
not for parts of it today.

Domain is good software. A case written as an aggregate with typed commands,
events and rejections reads better than our route handlers, its history comes
free, and one declaration gives a typed client, OpenAPI, MCP tools and a CLI.
But the spike hit a structural problem on the one thing Chip cares most about,
instant lists. A Domain view keeps its whole state as one stored value and
**stores a full copy of that state with every event it applies, forever**. An
org-wide case list is one view key, so its storage grows with cases × events.
1,000 cases already took 142 MB in one Durable Object, and at about five events
per case an org would hit Cloudflare's 10 GB per-object limit at roughly 3,000
cases (extrapolated). Every live update also sends the whole list down the
socket. Domain's write-to-list time grew with the list: 60 ms at 1,000 small
rows, 178 ms at a 2.4 MiB list. Ours, through a full API write, stayed at
103–132 ms up to 30,000 cases, of which commit to tab was 24–51 ms.

Even without that, Domain can't hold everything. Better Auth, the hash-chained
audit log, search, billing meters and cross-org reporting would stay in
Postgres, so we'd run two sources of truth instead of one. Chip's "one sync
layer for the entire platform" is closer with what we already have. Design doc
11 already syncs cases, agents and the inbox as rows and refreshes every other
surface by change notice. Turning more of those surfaces into synced rows is an
extension of the current pipe, not a rewrite. That is a decision for Chip
(below), not something I built.

**This would flip to "spike it again" if** Domain ships live reads that send
only the change (alchemy-run/alchemy#3811), bounds what a view stores per event,
adds session revocation (#3570) and a backup/restore path (#3682, #3714), and
goes two releases without breaking its API.

## What I built

`research/alchemy-domain-spike/` on the branch, standalone (not in the pnpm
workspace), on `@alchemy.run/domain` and `@alchemy.run/cloudflare` 2.0.0-beta.88
with `effect` 4.2.0.

- **Case aggregate** (`src/Case.aggregate.ts`): `CreateCase`, `ChangeStatus`,
  `AssignCase`, `RequestApproval`, `DecideApproval`, with typed rejections
  (`CaseClosed`, `ApprovalNotPending`, …). Tenant and agent access is checked in
  each `decide`. Every event carries `orgId` and `agentId` so list views can
  route by them.
- **Views**: `OrgCases` (every case of an org, keyed by org id, for Owners and
  Admins), `AgentCases` (one agent's cases, keyed by org/agent, for Members
  whose groups reach it) and `CaseHistory` (a case's events with who did them).
  Both list views emit one `CaseRowChanged` per change.
- **Api** (`src/CasesApi.api.ts`) served from a Worker on Durable Objects
  (`src/Worker.ts`, `alchemy.run.ts`). `alchemy dev` ran it in local workerd
  with no Cloudflare credentials.
- **Session** is a spike stand-in: the bearer token is the actor as unsigned
  JSON (`src/SessionLive.ts`). A real one would read a Better Auth session,
  which is why the numbers below add our measured session cost.
- `bench/inmemory.ts` checks the rules in memory through the Api's middleware.
  Output: another org's owner gets `Forbidden` creating in org A and
  `NoSuchCase` changing its case; a Member gets `NoSuchCase` on an agent they
  can't see and `Forbidden` on the org list; a second decision on the same
  approval is `ApprovalNotPending`; the case history lists all six events in
  order.
- `bench/domain-bench.ts` is the Domain side of the benchmark, and
  `apps/api/test/sync-bench.test.ts` is ours (it runs in the API's vitest
  Workers pool with real Durable Objects and local Postgres, like
  `sync-large.test.ts`).

Run:
`cd research/alchemy-domain-spike && npm install --legacy-peer-deps && npx alchemy dev --stage spike`,
then `bun bench/domain-bench.ts http://localhost:1337 1000 50`. Ours:
`cd apps/api && npx vitest run test/sync-bench.test.ts`.

## Measurements

Both sides ran in local workerd on the same 4-core machine, one at a time, on
2026-12-04. Times are milliseconds, p50 / p95. These are local numbers, so they
compare the two designs. They aren't production latencies.

|                                           | Domain spike                                     | Our sync pipe                                                 |
| ----------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| **1,000 cases** (list ~0.25–0.4 MiB)      |                                                  |                                                               |
| First paint: list snapshot                | 19 / 369 over HTTP; watch's first frame 19 / 131 | seed 67 / 94; socket hello→ready 47 / 66                      |
| Member's list (500 cases)                 | 8 / 9                                            | socket 37 / 41                                                |
| Write call returns                        | 13 / 29 (command)                                | 103 / 133 (`PUT /cases/{id}/assignees`)                       |
| Write → change in an open list            | 60 / 91                                          | 103 / 134 (arrives before the PUT returns)                    |
| Commit → change in an open list           | ≈47 (p50 write → change minus p50 command)       | 24 / 28                                                       |
| **2,000 cases padded to a 2.4 MiB list**  |                                                  |                                                               |
| First paint                               | 61 / 203 (HTTP); watch 62 / 74                   | socket 91 / 109 (seed is skipped above 1,000 cases by design) |
| Write → change in an open list            | 178 / 300                                        | 116 / 142                                                     |
| Commit → change in an open list           | ≈164 (same subtraction)                          | 30 / 39                                                       |
| Bytes sent per change                     | 2.41 MiB (whole list)                            | one row                                                       |
| **10,000 cases**                          | not run (see below)                              | socket 110 / 171; commit → tab 34 / 38                        |
| **30,000 cases**                          | not run (see below)                              | socket 223 / 275; commit → tab 51 / 56                        |
| Session check (Better Auth `get-session`) | not in the spike                                 | 15–18 p50                                                     |

Caveats, so the table isn't read wrong:

- **Domain's reads skip a session lookup.** Every Domain call and socket upgrade
  would pay one too. Add about 17 ms to the Domain first-paint numbers for a
  fair comparison.
- **Our write path does more work.** `PUT /assignees` checks roles and
  visibility, writes audit events into the hash chain and waits for the sync
  poke before it answers. So compare "commit → change" for the pipes themselves,
  and "write → change" for what a person feels.
- **Domain's cost grows with the list.** Between 1,000 small rows and a 2.4 MiB
  list, write → change went from 60 to 178 ms and seeding slowed from 16 to 8
  cases a second. The cause is in the source: each apply stores the whole view
  state and an entry holding it again (`DurableObjects.ts:2472–2477`,
  `ViewEntry.state` at `Platform.ts:1135–1139`), and each `events` frame carries
  the view's whole state (`ReadRpcs.ts:151–155`). The `watch` frame is the whole
  state by design.
- **Why no Domain run at 10,000 or 30,000.** Seeding ran at 8–16 commands a
  second locally, and storage made it pointless. The local SQLite file of the
  org list object was **2.6 GB after 2,050 events** in the padded run and **142
  MB after 1,070 events** with ordinary rows (2,050 stored entries of 2.5 MB
  each, measured with `sqlite3` on `.alchemy/local/…-Cases.Domain/*.sqlite`).
  The 142 MB fits about 250 bytes per row per stored entry. Extrapolated, and
  not run: at five events per case that is about 1,100 × cases² bytes, which
  reaches the 10 GB per-object limit near 3,000 cases. The list's own state
  value (409 KB at 1,000 rows) reaches the 8 MB value limit near 20,000 cases.
  Docs confirm entries are never deleted ("Events, state and the views' entries
  are never deleted", /domain/cloudflare) and that each key's input log is "kept
  for good" (/domain/view).
- Domain's in-memory run and our numbers are single runs of 30–50 changes. The
  p95s are noisy.

What would avoid the growth inside Domain: a list view with no state (emit
only), which gives up a snapshot, so first paint means replaying every event; or
a projection into a store we own plus a query, which is our current design
rebuilt on top of Domain. Neither is measured.

## Requirement by requirement

| Need                                                        | Today                                                                                                                                                                                                                        | Domain                                                                                                                                                                                                                                                                                                                                                                                                         | Better?                                                               |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Tenant isolation, RLS-equivalent                            | Postgres RLS forced on every tenant table with `app.org_id` per transaction (`packages/db/migrations/0001_security.sql:80–83`, `packages/db/src/client.ts:55–63`), plus route checks, plus `apps/api/test/isolation.test.ts` | No tenant concept. Isolation is code in every `decide` and `validate`; aggregate ids are global (my first bench run collided on case ids across orgs). Nothing like RLS sits underneath as a second wall                                                                                                                                                                                                       | **No.** One wrong `validate` leaks, with no database layer to stop it |
| Per-person visibility in lists                              | One socket per tab; the org's DO filters rows by access.ts and sends deletes when access changes (design doc 11, invariant 2)                                                                                                | `validate` admits or refuses a whole key (/domain/view-security). A Member who sees 20 agents needs 20 keys, so 20 WebSockets. A grant revoked elsewhere doesn't end a watch until that key changes or the session expires; revocation is open (#3570)                                                                                                                                                         | **No**                                                                |
| Case lifecycle, approvals, review edits with history        | Status and approvals in Postgres rows; history in the audit log                                                                                                                                                              | Aggregate + events + typed rejections; history is the event stream; `Verify` can prove invariants                                                                                                                                                                                                                                                                                                              | **Yes, the model is better.** This is Domain's real strength          |
| Audit log (hash chain, signed daily)                        | Append-only table, gap-free per-org sequence, written in the same transaction as the action (docs/design/02-audit-chain.md, decisions 1–4)                                                                                   | Per-instance streams, "no total order" between sources (/domain/model). A chain needs one org-wide audit key (≈1,000 req/s per object, /domain/backfill) or a projection, which can't share the action's transaction                                                                                                                                                                                           | **No.** The chain stays in Postgres                                   |
| Retention and deletion (deleting a case deletes everything) | Row deletes and the purge job (`apps/api/src/purge.ts`), retention settings (`0026_retention.sql`)                                                                                                                           | `Rewrite` with `delete: true` per instance; views refold; every projection needs a `rewrite` handler; live clients keep what they already got (/domain/rewrite). No bulk delete by org. R2 files, the runtime DO and the sandbox are outside it either way                                                                                                                                                     | **No.** More machinery for the same result                            |
| Billing meters                                              | Postgres metering (`0025_metering.sql`), Autumn                                                                                                                                                                              | A view per org per period (a hot key) or a projection to Postgres. Autumn stays external                                                                                                                                                                                                                                                                                                                       | No gain                                                               |
| Cross-org admin, reporting, search                          | SQL; `case_search` tsvector + GIN (`0028_case_search.sql:14,20`)                                                                                                                                                             | No SQL over state. Queries read a store a projection writes (/domain/query), so Postgres stays for this                                                                                                                                                                                                                                                                                                        | **No.** It adds a second store                                        |
| Instant lists, live multiplayer                             | Measured above                                                                                                                                                                                                               | Measured above; whole-state frames and per-event storage                                                                                                                                                                                                                                                                                                                                                       | **No** at org scale                                                   |
| /v1 API, SDK, CLI, MCP                                      | 178 OpenAPI routes (Hono + zod-openapi), MIT SDK and CLI, versioned `/v1` policy                                                                                                                                             | Generates a typed RPC client, plain HTTP + OpenAPI, an MCP server and a CLI from one Api. Its own docs say a public API should be your own `HttpApi` calling the Api in process (/domain/http-api). MCP lists every tool to every client, can't filter per caller, asks no approval before writes, and doesn't expose live reads (/domain/mcp, Limits)                                                         | **Better for internal tools, not for our public surface**             |
| Self-hosting via our installer                              | Postgres + Workers from the Alchemy stack                                                                                                                                                                                    | Deploys from the same Alchemy stack into the customer's account; Apache-2.0; no Postgres needed for events                                                                                                                                                                                                                                                                                                     | Even. Portable either way                                             |
| Backups                                                     | Postgres backups on PlanetScale (their settings not checked here)                                                                                                                                                            | DO point-in-time recovery "breaks the model" (/domain/correcting-mistakes); no export or verbatim restore (#3682, #3714 open)                                                                                                                                                                                                                                                                                  | **No**                                                                |
| Schema evolution                                            | Expand and contract, `pnpm check:migrations`                                                                                                                                                                                 | Events are immutable; add optional fields or new events; bump a view's version and the deploy backfills (waits up to 30 min by default, /domain/backfill)                                                                                                                                                                                                                                                      | Different, not better. Backfills cost a full replay                   |
| Debugging                                                   | SQL on any table                                                                                                                                                                                                             | Spans and logs (/domain/observability); state is opaque values inside thousands of objects                                                                                                                                                                                                                                                                                                                     | **No**                                                                |
| Maturity                                                    | Ours                                                                                                                                                                                                                         | beta.84 (2026-10-24), beta.85 (11-02), beta.86 and .87 (11-12), beta.88 (12-03 on npm). Domain broke in each of the last three (handoffs/PRE-211/research/alchemy-ai-domain.md). 71 open issues with "domain" in the title on 2026-12-04, including a scheduling write outside a transaction (#3870). Peers `effect ~4.2.0`; our infra is on beta.87 and `effect ^4.1.4`; nothing else in the repo uses Effect | **No**                                                                |

## Can Domain be one sync layer for the whole platform?

Chip asked (04:00Z): "I'd love to have a sync layer that works on the entire
platform if domain can do that, it's just good software." Surface by surface:

- **Cases, inbox, agents:** possible in shape, but not at org scale (storage
  growth and whole-list frames above), and per-person visibility costs a socket
  per agent.
- **Deployments, settings, members, groups:** members, sessions and orgs belong
  to Better Auth, which stores in Postgres. Domain would need a mirror of them
  to decide access, so there'd be two truths for who may see what.
- **Billing:** Autumn is the source; Domain could only mirror it.
- **Audit:** the chain needs a per-org total order in the same transaction as
  the action. Stays in Postgres.
- **The runtime's writes from the CaseRuntime DO:** would become commands. That
  part fits well.
- **Public API, MCP:** generated surfaces don't fit a versioned public contract
  (Domain's own advice), and MCP lacks per-caller filtering and approvals.
- **Docs:** static; nothing to sync.

So Domain can't be the one layer; Postgres stays whatever we do. Our pipe was
built to be that layer (design doc 11: "There is no second read path"). Today it
syncs cases, agents and the inbox as rows and covers every other surface with
change notices that refetch the API. Getting to "every surface is synced rows"
means adding entities to the same pipe: a deferred trigger, a projection in
`apps/api/src/sync/projection.ts`, a row type in `packages/sync/src/protocol.ts`
and a TanStack DB collection. That is a product decision (below), and I haven't
built any of it.

## If Chip adopted it anyway: plan and size

Not recommended; sized so the cost is visible.

1. Upgrade infra to Alchemy beta.88 and Effect 4.2, and bring Effect into
   apps/api and the app (none today).
2. Model cases, approvals, assignments and memories as aggregates; decide the
   list shape (per-agent and per-day keys to dodge the growth above, or
   projections back to Postgres).
3. Mirror Better Auth membership, groups and grants into Domain for access
   decisions.
4. Rewrite the 178 routes over the Api, keeping our own `HttpApi` for `/v1` and
   the SDK.
5. Replace `packages/sync` and the app's TanStack DB collections with Domain
   clients. There is no React or TanStack DB adapter: the docs ship Foldkit and
   Effect UI adapters, the latter marked "Experimental", so the typed Effect
   client would need our own glue.
6. Re-prove tenant isolation without RLS underneath, port 80 API test files,
   write a backup and export path Domain doesn't have.

Scope it replaces: 91 Drizzle tables (2,958 lines), 59 migrations, ~48,500 lines
in `apps/api/src`, the sync pipe (2,171 lines in `apps/api/src/sync`, 484 in
`packages/sync`), and the data layer of a ~65,000-line app. My rough size:
several engineer-months before parity, on a dependency that has broken its API
every two to three weeks. Unverified estimate.

## Decisions for Chip

1. **Keep Postgres + the sync pipe, and don't adopt Domain** (recommended), or
   spike Domain further anyway.
2. **"One sync layer for the entire platform":** extend our pipe so more
   surfaces are synced rows instead of notices + refetch? If yes, which first:
   deployments, members and groups, settings, billing state? This is new scope
   he hasn't approved.
3. **Revisit Domain later** when #3811, #3570 and a backup path ship and the API
   holds still for two releases? I can leave a watch note for Captain.

## Open questions (not asked for)

- Borrow Domain's ideas without the framework: a typed command per case action
  with declared rejections, and case history read from the audit events we
  already write.
- Whether a list view with no state plus a projection-backed snapshot would hold
  up in Domain. Not measured.
- Whether Domain's generated MCP and CLI could serve internal ops tools only,
  beside our public `/v1`.
- `AGENTS.md` names `apps/api/test/tenant-isolation.test.ts`; the file is
  `apps/api/test/isolation.test.ts`.

## Sources

All read 2026-12-04.

- Alchemy Domain docs (each also as `.md`): https://alchemy.run/domain,
  /domain/model, /domain/view, /domain/view-security, /domain/query,
  /domain/projection, /domain/api, /domain/http-api, /domain/mcp, /domain/cli,
  /domain/cloudflare, /domain/effect-cluster, /domain/backfill, /domain/event,
  /domain/rewrite, /domain/compaction, /domain/erasing-personal-data,
  /domain/crypto-shredding, /domain/correcting-mistakes, /domain/sessions,
  /domain/optimistic-updates, /domain/effect-ui, /domain/in-memory,
  /domain/tutorial/part-5, https://alchemy.run/llms.txt.
- npm: `@alchemy.run/domain` versions and publish times, `dependencies` and
  `peerDependencies` of 2.0.0-beta.88; `@alchemy.run/cloudflare@2.0.0-beta.88`
  peers; `effect` dist-tags.
- Source: `@alchemy.run/domain@2.0.0-beta.88` `src/ReadRpcs.ts:151–155`,
  `src/Platform.ts:1135–1139`, `src/DurableObjects.ts:2472–2477`,
  `src/View.ts:400–520`. Example: alchemy-run/alchemy
  `examples/cloudflare-domain` at 434de60.
- Issues: alchemy-run/alchemy #3811, #3570, #3714, #3682, #3870, #2329 (GitHub
  search, 71 open issues with "domain" in the title).
- Cloudflare Durable Objects limits:
  https://developers.cloudflare.com/durable-objects/platform/limits/ (10 GB per
  object, 8 MB key + value).
- Ours, preprocess/preprocess at fa6ac88: `docs/design/11-live-sync.md`,
  `docs/design/02-audit-chain.md`, `packages/sync/src/protocol.ts`,
  `packages/sync/src/client.ts`, `apps/api/src/sync/*`,
  `packages/db/migrations/0001_security.sql`, `0058_sync.sql`,
  `0028_case_search.sql`, `packages/db/src/client.ts`,
  `apps/api/test/sync-large.test.ts`, `apps/api/test/sync-harness.ts`,
  `infra/package.json`.
- Background: drive `handoffs/PRE-211/research/alchemy-ai-domain.md`,
  `agent-modes.md`.
