# A Cloudflare-native data layer: a Durable Object per case and per org, D1, our own sync

Research spike for PLAT-232, written 2026-12-04. Branch
`research/platform-cf-native` of preprocess/preprocess. It will never be merged
and has no PR. No production reads, no Cloudflare account, no sign-ups, no
secrets. Everything ran locally.

## Verdict

**Yes for cases, lists and live sync, on two conditions.** A Durable Object per
case and one per org beat Postgres (PlanetScale through Hyperdrive) plus a sync
pipe on the goals that matter most:

- An open list showed a write 5.5–6.5 ms p50 after the call was made, at 10k
  to 30k cases. The baseline took 103–116 ms at 1k–2k cases; its write → tab
  at 10k and 30k wasn't reported, and its commit → tab grew to 51 ms at 30k.
- The object boundary is the tenant boundary.
- A deleted case leaves 4 KB behind.
- Self-hosted installs no longer need their own Postgres.

The first condition: D1 can't hold Better Auth with today's guarantees. An
action and its audit event don't commit atomically, and SCIM refuses to run. So
auth needs a Durable-Object SQLite adapter, or it stays on Postgres. The second:
cross-org reporting, admin lookups and backups become pipelines and tools we
build and maintain ourselves. That is the real ongoing cost of this design. All
numbers are local, so they compare the two designs. They are not production
latencies.

## What was built

All code is in `research/platform-cf-native/`:

- `spike/` is a Worker with two SQLite-backed Durable Object classes, plus
  benchmarks and their raw results.
- `auth/` is Better Auth 1.7.29 on local D1 (a subagent built it; findings in
  `auth/FINDINGS.md`).
- `facts/` holds Cloudflare platform facts with sources and local probes
  (`facts/FACTS.md`).

**CaseDO** (`spike/src/case.ts`), one per case. It is the case's system of
record. It holds:

- meta (the list row)
- the event log
- answers and answer revisions
- approvals
- the thread
- file references (bodies in R2)
- the case's own audit hash chain
- an outbox to the org object

Every write commits once, here, in `transactionSync`, together with the outbox
rows the org object must learn about. `apps/runtime/src/case-runtime.ts`
already keeps the run capture in a Durable Object's SQLite (the `capture`,
`capture_messages` and `capture_sent` tables). So the runtime and the record can
be the same object.

**OrgDO** (`spike/src/org.ts`), one per organization. It holds:

- members, groups and agent grants (access checks)
- the case index (one list row per case), with indexes on `version`,
  `updated_at` and `(agent_id, updated_at)`, plus a partial index on open
  statuses
- per-agent status counts
- the approval inbox
- the org audit chain, which links every case chain
- the live sync sockets (hibernatable WebSockets)

Each case's outbox is applied with a per-case cursor (`case_cursor`). A
duplicate is skipped and a gap is refused, so a delivery lands exactly once, in
order. A failed delivery retries from the case object's alarm.

**Sync protocol** (`OrgDO.hello`, `OrgDO.page`, `OrgDO.broadcast`):

- `hello` with no cursor gets a reset, a snapshot in frames, then a catch-up of
  everything after the snapshot's version, then `ready`. There is no await
  between the catch-up and `ready`, so nothing committed in between is missed.
- `hello` with a cursor gets only the catch-up.
- After a commit the org object sends each socket only the rows that member can
  see (agent grants through groups).
- Revoking a grant drops that agent's rows from the member's open tabs in one
  frame.
- Older rows load on demand with `page`, newest first, keyset by
  `(updated_at, id)`, optionally for one agent.
- A snapshot can be all rows, a member's agents, or a window: open cases plus
  the last N days. Rows can be sent as objects (today's `SyncCase` shape) or as
  column arrays.

**Not built:** Better Auth in front of the spike (the Worker takes the caller
from an `x-user` header), a D1 table for id lookups (routes carry the org id),
search, the reporting pipeline, the Autumn calls and exports. These are
discussed below as designs.

**Behaviour checks** (`spike/bench/smoke.mjs`, all 9 steps pass):

1. An idempotent create; a retry returns the same case.
2. A member can't start a case on an agent they can't see.
3. A case on a hidden agent reaches the owner's tab and never the member's.
4. An approval requested by the agent and decided by a person moves both the
   inbox row and the case row.
5. An agent write over a person's answer, and over a confirmed answer, both get
   409.
6. Assignment and status changes reach the tabs.
7. Revoking the member's grant drops the agent's rows from their tab.
8. Reconnecting with a cursor gets only the catch-up.
9. Delete removes the case. The object shrinks from 65,536 to 4,096 bytes, the
   tabs get a tombstone, the audit event stays in the org chain, and replaying
   the creating idempotency key returns 410.

The org stats at the end of the smoke run show 11 apply calls, 22 rows applied,
0 duplicates and 0 gaps. The audit chain holds 12 events, from
`organization.created` to `case.deleted`.

## Options against the platform's goals

| Goal | A. DO per case + DO per org (this spike) | B. Postgres via Hyperdrive + sync pipe (today) |
| --- | --- | --- |
| Speed: write to open list | 5.5–6.5 ms p50 locally, flat from 10k to 30k cases | 103–116 ms p50 locally at 1k–2k cases (baseline report) |
| Speed: first paint | Window (open + 14 days): 13–68 ms at 10k–100k cases, 430 ms at 1M | Socket 110 ms p50 at 10k, 223 ms at 30k |
| Multiplayer | A commit reaches every open tab in 3.9–4.8 ms p50, filtered per member, from the object that committed it | Commit → tab 24–51 ms p50, growing with list size (poke, then query, then send) |
| Tenant isolation | Physical. Each org and each case is its own SQLite database, so a query can't reach another tenant's rows | Logical: `org_id` predicates and roles in one shared database |
| Audit | Per-case chains linked into an org chain, committed in the same transaction as the change. Exactly once under 30% injected delivery faults. Daily signed batches to R2 work | Hash chain in Postgres, atomic with the change (`apps/api/src/auth.ts:4-8`) |
| Deletion and retention | `deleteAll` takes a case to 4 KB; a tombstone refuses replays. Gone from PITR after 30 days (docs, untested) | Row deletes across tables; backups keep data until they expire |
| Self-hosting | Uses only what a customer's Cloudflare account has (DO, D1, R2) | The customer must bring a Postgres (`infra/src/database.ts:1-5`) |
| Configurability | Per-object jurisdiction (`eu`, `fedramp`) is available per org if the product wants it | One database location per deployment |
| Agent-drivability | One object per case holds everything an agent touches, beside the runtime's own capture | Agent writes go Worker → Hyperdrive → Postgres, a network hop per query |
| Cross-org reporting, admin, support | No cross-tenant SQL. Needs a pipeline (Basin Pipelines → Iceberg on R2 → Basin SQL) and lookup tables we build | Plain SQL |
| Auth (Better Auth) | D1: not atomic, SCIM refuses. Needs a DO-SQLite adapter, or Postgres for auth | Fully supported, transactions and SCIM included |
| Backups and export | PITR 30 days (docs; can't be tested locally). No GA export for DOs; we would write one | Mature: PITR, dumps, branching |
| Maintenance risk | We own the sync protocol, per-object schema migrations, export, the reporting pipeline and an auth adapter | We own the sync pipe; the database tooling is standard |

## Measurements

**Method.** One 4-core AMD EPYC machine with 16 GiB, Linux, Node v24.22.3,
running wrangler 4.171.0 (workerd 1.20261201.1) with `wrangler dev
--persist-to .state` at compatibility date 2026-11-20. Clients are Node `ws`
8.23.1 and `fetch` on the same machine, with one clock. Every result file
records the machine and the time of its run. Local workerd runs the Worker,
every case object and the org object in one process on one thread. So
concurrency numbers are a floor, and sequential numbers are the fair
comparison. Times are ms, p50 / p95. Raw results are in
`spike/results/*.json`, and logs are in `spike/results/run-all.log`,
`run-rest.log` and `run-rest2.log`.

**Baseline.** The baseline numbers come from the same kind of 4-core machine
and the same local workerd setup, measured the same day. They are in the
report on `origin/research/alchemy-domain-vs-sync`
(`research/alchemy-domain-vs-sync.md`, "Measurements"; its bench is
`apps/api/test/sync-bench.test.ts` on that branch). I didn't re-run them here.

### Write latency and change delivery

`spike/bench/latency.mjs` sends 300 writes sequentially, then 300 more at
concurrency 10. Each write is an assignment command through the API Worker on a
seeded org, with that many tabs open. One run per row.

- **ack** is the POST until its response.
- **write → tab** is the POST until an open tab has the row.
- **commit → tab** runs from `Date.now()` in the case object at commit to the
  tab having the row.

| Index rows / open tabs | ack | write → owner tab | write → member tab | commit → tab |
| --- | --- | --- | --- | --- |
| 10k / 20, sequential (`latency-10000-20.json`) | 9.5 / 13.8 | 6.3 / 9.2 | 6.2 / 9.1 | 4.4 / 6.0 |
| 10k / 200, sequential (`latency-10000-200.json`) | 9.7 / 14.3 | 6.5 / 9.9 | 6.5 / 9.7 | 4.8 / 6.8 |
| 30k / 20, sequential (`latency-30000-20.json`) | 8.3 / 14.8 | 5.5 / 9.4 | 5.5 / 9.3 | 3.9 / 6.4 |
| 10k / 20, 10 concurrent | 60.6 / 82.8 | 34.0 / 54.9 | 34.0 / 54.8 | 9.9 / 15.7 |
| 10k / 200, 10 concurrent | 55.5 / 95.1 | 32.4 / 59.0 | 32.4 / 59.0 | 10.8 / 17.3 |
| 30k / 20, 10 concurrent | 45.4 / 88.7 | 25.1 / 47.7 | 25.0 / 47.6 | 7.6 / 12.9 |
| Baseline, 1k cases | 103 / 133 (PUT returns) | 103 / 134 | — | 24 / 28 |
| Baseline, 2k cases (2.4 MiB list) | — | 116 / 142 | — | 30 / 39 |
| Baseline, 10k / 30k cases | — | not reported | — | 34 / 38, 51 / 56 |

- The tab has the row before the ack arrives, because the case object delivers
  to the org object before its response leaves the Worker.
- In the same runs, a 2 KB model-turn event committed in the case object only
  took 4.1–4.8 / 7.3–7.6. A Worker → case object RPC with no SQL took
  3.1–3.8 / 5.7–6.0. So committing an event costs about 1 ms above the RPC
  floor.
- The baseline's write does comparable work: role checks, audit events and the
  sync poke. Ours checks access in the org object, links the case and org audit
  chains, and fans out.
- Neither side includes the Better Auth session check. In `auth/`,
  `get-session` on D1 takes 7.5 / 10.6 by cookie, 4.2 / 5.7 with `cookieCache`
  (no D1 query), 6.4 / 9.6 by bearer, and 8.4 / 11.2 for an API key verify,
  against a 2.2 / 3.4 no-op (`auth/FINDINGS.md` Q4, one run each).

### The org object's own cost

`spike/bench/apply-bench.mjs` applies 10,000 new-case deliveries (list row plus
audit link) back to back inside the org object. Three runs each
(`org-apply-10000.json`):

- With 0 tabs: 1,478–1,495 ms, which is 148–149 µs per delivery, or about
  6,700 per second.
- With 20 tabs open: 1,865–1,904 ms, which is 186–190 µs per delivery, or about
  5,300 per second.

### Burst of creates

| Path | Concurrency | Creates/s | Create p50 / p95 | File |
| --- | --- | --- | --- | --- |
| HTTP through `wrangler dev` | 50 | 66 | 760 / 1,042 | `burst-10000-50.json` |
| Inside the Worker (no HTTP) | 1 | 69 | 13 / 18 | `burst-in-worker-500.json` |
| Inside the Worker | 10 | 58 | 145 / 189 | `burst-in-worker-500.json` |
| Inside the Worker | 50 | 58 | 791 / 1,179 | `burst-in-worker-10000.json` |
| Inside the Worker | 200 | 35 | 4,908 / 6,650 | `burst-in-worker-10000.json` |

All runs had 10 tabs open. All 10,000 creates were indexed with 0 duplicates and
0 gaps.

A create runs one org authorize RPC, a new case object with its schema, and an
org apply with a broadcast. Locally it takes about 13 ms, and concurrency adds
no throughput: one workerd thread runs every object, so throughput is
1 / (cost of a create). This doesn't predict production, where each case object
runs on its own.

In production the shared part is the org object. Each create costs it two
requests (authorize and apply). Cloudflare documents a soft limit of 1,000
requests/s per object (`facts/FACTS.md` §5). That suggests about 500 creates/s
per org unless authorization or applies are batched. This is inferred, not
measured.

In the HTTP burst, the owner's tab got each row 109–221 ms (p95 / p50) before
the creator got the HTTP response. `ackToOwnerTab` in `burst-10000-50.json` is
negative on purpose: the org apply and broadcast finish before the queued
response gets out.

The in-worker runs show `applied.calls: 0` in their stats. Those counters live
in memory, so the org object was recreated at some point during those runs. Its
persisted index held all 10,000 rows, and the dev server log shows no error
other than the injected faults. I didn't find the cause.

### Delivery under faults

`spike/bench/faults.mjs`, one run (`faults-200-0.3.json`), with 200 cases and a
30% drop rate at three points:

- the case object drops a delivery before sending it
- the org object drops it before applying it
- the org object applies and broadcasts, then loses the ack

The results:

- 970 case deliveries failed and were retried from alarms.
- The org object skipped 1,064 duplicates, applied 2,600 rows and saw 0 gaps.
- The open tab ended with every case.
- The org audit chain holds 1,201 events (1 + 6 × 200). All 200 case chains
  verify inside it, and changing one stored event is detected.
- With faults off, the outbox drained in 264 ms.

All 539 "Uncaught Error" lines in the dev server log are these injected faults
(`injected: lost before apply` at `org.ts:219`, `injected: applied, ack lost` at
`org.ts:293`). No other error appears.

### First sync and paging

`spike/bench/sync.mjs` seeds the index with N rows. `updated_at` is spread over
365 days and about 6% of the agents are visible to the member. It measures
`hello` → `ready` with every row applied. Three runs per variant (two at 1M).
All values come from runs after member and window snapshots moved onto the
indexes (`sync-10000.json` … `sync-1000000.json`). The 10k file is a separate
re-run, made after the batch run timed out once on a page request. A clean
re-run passed, and the timeout didn't come back at 50k, 100k or 1M.

| Variant (rows sent) | 10k | 50k | 100k | 1M |
| --- | --- | --- | --- | --- |
| Owner, all rows, row objects, 500 per frame | 89 / 120 (4.1 MiB) | 1,172 / 1,258 (20.5 MiB) | 756 / 783 (40.9 MiB) | 7,165 / 8,925 (409.6 MiB) |
| Owner, all rows, column arrays, 2,000 per frame | 76 / 84 (1.8 MiB) | 620 / 634 (8.7 MiB) | 561 / 640 (17.4 MiB) | 4,955 / 5,141 (174.3 MiB) |
| Same, with permessage-deflate | 98 / 118 (0.3 MiB on the wire) | 559 / 925 (1.7 MiB) | 1,035 / 1,064 (3.4 MiB) | 8,283 / 8,373 (33.7 MiB) |
| Member, their agents only, through `(agent_id, updated_at)` | 14.8 / 31.8 (581 rows) | 31 / 32 (2,989) | 80 / 106 (5,913) | 665 / 691 (60,307) |
| Owner, open cases + last 14 days | 12.6 / 17.5 (522 rows) | 24.5 / 451 (2,768) | 68 / 69 (5,597) | 430 / 468 (55,765) |
| A page of 500 older rows (20 pages) | 10.3 / 14.6 | 12.6 / 35.3 | 14.0 / 17.9 | 13.6 / 22.1 |
| A page of 500 rows of one agent (20 pages) | 2.3 / 2.9 | 2.4 / 7.0 | 4.7 / 5.2 | 5.5 / 6.2 |

Before the member snapshot used the agent index, a member's first sync at 1M
took 8,233 / 8,310 ms (first run, since replaced in `sync-1000000.json`; the
value is in `results/run-all.log`). The org object holds 220–229 KB per 1,000
index rows, so 1M cases take 228,753,408 bytes for the index alone.

The baseline's first paint was a socket hello → ready of 110 / 171 at 10k and
223 / 275 at 30k. A full snapshot here is in the same range at 10k (76–89 ms).
The gain comes from not sending everything.

### Storage per object

`spike/bench/sizes.mjs`, one run (`sizes.json`), with bytes from
`ctx.storage.sql.databaseSize`:

| What | Bytes |
| --- | --- |
| Org object, empty after setup (members, groups, agents, grants) | 380,928 |
| Org object, per real case (1,000 cases through the API, each created, an approval requested and decided, an answer set, assigned and completed: list row, cursor, approval row and 6 audit events) | 3,199 |
| Org object, per 1,000 list rows alone (100k seeded) | 224,748 |
| Org object, per audit event alone (100k seeded, 40-byte data field) | 413 |
| Case object, empty after create | 65,536 |
| Small case: 50 runtime events of 1 KB, 5 thread messages, 40 answers, 20 revisions, 1 approval, 1 file | 151,552 (0.14 MiB) |
| Medium case: 300 events, 20 messages, 150 answers, 100 revisions, 4 approvals, 4 files | 536,576 (0.51 MiB) |
| Large case: 2,000 events, 100 messages, 600 answers, 500 revisions, 20 approvals, 20 files | 3,067,904 (2.93 MiB) |

A large case object is more than 3,000 times under the 10 GB per-object limit.
The org object is the one that grows. At 3,199 bytes per real case, 1M cases
take about 3.2 GB, and about 3.1M cases fill 10 GB. The six audit events are
2,478 bytes of that (77%). Without them a case costs about 720 bytes in the org
object, so 10 GB holds about 14M cases, and the list index alone holds about
44M rows.

These projections are arithmetic on one run. Real cases may log more than six
audit events each.

### Audit batches in R2

`spike/bench/audit.mjs`, one run (`audit-batch.json`): 300 cases with 4 audit
events each, plus org creation, for 1,201 events in total.

The org object wrote the day's events to R2 in 83 ms:

- an NDJSON file of 703,257 bytes, which is 586 bytes per event
- a manifest signed with Ed25519, holding the first and last seq, the previous
  day's head hash, the head hash and the SHA-256 of the file

A verifier holding only the public key checked the signature, the file hash,
every link from the manifest's previous hash, and the head. A manifest with one
field changed failed verification, and a second write for the same day was
refused.

Two caveats:

- The refusal is a `head()` check, so two writers racing could both pass it.
  A conditional write or an R2 bucket lock rule would close that, but neither
  was tested.
- The spike passes the signing key in the request. A real key would be a
  Worker secret.

## Partial sync: what a tab holds

A full snapshot grows linearly. It takes 0.6 s and 17 MiB at 100k cases and
5.0 s and 174 MiB at 1M, which breaks the 300 ms warm and 1 s cold navigation
budgets. A window or a member's slice stays fast because its cost follows the
rows sent, not the org's size. The proposal (`facts/FACTS.md` §10 compares
Linear, Zero, Electric and TanStack DB):

1. **Eager.** Open cases plus recent cases, the per-agent status counts (sent
   in `ready`, so totals are right without every row), the approval inbox and
   small reference tables. This was measured: 13–68 ms at 10k–100k cases.
   - The window should be bounded by rows as well as days: at 1M, 14 days was
     55,765 rows and 430 ms.
   - How many days or rows to hold is a product decision (open question 1).
2. **On demand.** Older cases page in newest first by `(updated_at, id)`, or by
   agent. A page of 500 rows took 10–14 ms p50 and 15–35 ms p95 locally at
   10k–1M cases; a page for one agent took 2–6 ms p50. A paged row
   joins the live set: later changes to it arrive like any other.
3. **Filters, sorts and counts** over held rows run in the browser within the
   100 ms budget. Anything outside the held set asks the org object.
   - FTS5 works in DO SQLite: MATCH took 2.9–3.8 ms p50 at 100k rows
     (`facts/FACTS.md` §1). The index adds 48–60% to the database size, and
     triggers make inserts 4–6× slower.
   - Search was not built into the spike.
4. **Reconnect.** A tab reconnects with its cursor and gets only the catch-up
   (smoke step 8). It does a full reset when the epoch changes.

Column arrays send less than half the bytes of row objects at every size.
permessage-deflate cut the wire bytes about 5× but was slower locally, where
bandwidth is free. Whether it pays off over real networks is untested.

## Cross-org reporting, metering, billing and admin lookups

None of these were built. All four are designs grounded in `facts/FACTS.md`.

- **Reporting across orgs.** Each case object (or the org object's apply step)
  emits change events to a Basin Pipeline, which writes Iceberg tables on R2.
  Basin SQL then supports joins of all types, CTEs, window functions and
  `UNION` (`facts/FACTS.md` §8). Pricing is 10 GB scanned per month included,
  then $2.50/TB.
  - Analytics Engine fits operational metrics, but it holds only 3 months,
    samples, and its SQL can't join.
  - This pipeline replaces what Postgres gives for free today. Its schema has to
    evolve with the product: that is the main ongoing cost of option A.
- **Metering and billing (Autumn).** The case object sends usage through its
  outbox to `POST /v1/balances.track`. The outbox seq makes the idempotency key
  (Autumn dedupes for 24 h), and `timestamp` can be backdated, so a delayed
  retry still bills the right day (`facts/FACTS.md` §9). Entitlement checks use
  `balances.check`.
- **Admin and support lookups.**
  - Finding a case's org from a bare case id needs either an org prefix in the
    id or a D1 table written through the outbox. The spike's routes carry the
    org id, so neither was needed.
  - Finding a user by email is already a D1 query on Better Auth's tables.
  - Anything wider goes to Basin SQL.
- **Backups and export.** DO PITR covers 30 days, according to the docs; it
  can't be tested locally. There is no GA tool to export a Durable Object
  (cloudflare/cf#513 was closed unmerged). A chunked export to R2 driven by
  alarms is a design only (`facts/FACTS.md` §2).

## Risks

1. **Better Auth on D1** (`auth/FINDINGS.md` Q3 and Q6).
   - An org can commit without its owner membership.
   - An action and its audit event can't commit together.
   - The trigger outbox records changes but not who acted.
   - SCIM returns 501 (`SCIM_REQUIRES_NATIVE_TRANSACTIONS`).
   - The fixes are a Better Auth adapter on DO SQLite whose `transaction` wraps
     `ctx.storage.transaction`, or auth on Postgres. A single global auth object
     is write-serialized. `cookieCache` keeps cookie session reads off it, but
     bearer and API-key checks still hit it.
2. **Membership lives in two places.** Better Auth owns organization and member
   tables. The org object needs members, groups and grants for every access
   check and every broadcast. The two need an outbox between them, and a
   revoked member stays visible until it is applied.
3. **The org object serializes each org.** Locally it applies at 5,300–6,700
   deliveries/s. Cloudflare's soft limit is 1,000 requests/s per object, and a
   create costs two of them. An org-wide bulk import is bounded by that.
4. **The org object has a 10 GB ceiling** (Workers Paid).
   - With six audit events per case, that is about 3.1M cases.
   - Moving audit events out once their signed R2 batch exists raises it to
     about 14M (open question 3).
   - Past that, the index needs sharding, by agent or by year. This wasn't
     built.
5. **Schema migrations run per object.** Each object migrates itself when it
   wakes (the spike runs `CREATE TABLE IF NOT EXISTS` in its constructor).
   - Millions of case objects mean old migration code stays live until every
     cold object has woken, or a sweeper wakes them.
   - Expand and contract still apply.
   - Nothing shows "all migrated" in one place.
6. **Deploys and sockets.** Durable Objects reset when code updates, after up to
   300 s by default. Whether that closes hibernated WebSockets isn't documented
   (`facts/FACTS.md` §7). Tabs reconnect with their cursor either way, so the
   cost is a catch-up, not a reload.
7. **These are local numbers.** Production adds the Worker → object hop, the
   object → org hop and durable replication of each commit, and none of these
   were measured. The structural advantage should carry over: storage sits
   inside the object, and the object that commits a row also writes it to the
   sockets. Postgres pays a network round trip per query and a poke → query →
   send for fan-out. That is reasoning, not a measurement.

## Product gains

- Lists feel instant. A change reaches every open tab in single-digit
  milliseconds after its commit locally, and the time doesn't grow with the
  org's size (10k and 30k cases gave the same numbers).
- First paint depends on what a person needs, not on how big the org is. At
  100k cases, the open-plus-recent window was 68 ms and a member's slice
  80 ms locally.
- Access changes show up live: revoking a grant drops rows from open tabs in
  one frame.
- Deleting a case or an org is a `deleteAll`. Nothing is left in shared tables.
- Self-hosting gets simpler: no database for the customer to run or upgrade.
- An agent's case and the runtime that drives it are one object, so runtime
  events commit locally (about 1 ms above the RPC floor).

## Open questions (Chip's call)

1. How much a tab holds eagerly: which window (days, a row cap, or both), and
   what an "older" page looks like in the UI.
2. Where Better Auth lives: a DO-SQLite adapter we maintain, or Postgres kept
   for auth only. With Postgres, self-hosters still need Postgres.
3. How long audit events stay in the org object once their signed daily batch
   is in R2, and whether the R2 bucket gets a lock rule (Alchemy supports
   `locks`; per-plan availability is unknown, `facts/FACTS.md` §11).
4. Whether data location stays per deployment (`PREPROCESS_REGION`) or becomes
   per org, which Durable Object jurisdictions would allow.

## Reproduce

```sh
cd research/platform-cf-native/spike
npm install
npx wrangler dev --port 8799 --persist-to .state --log-level warn   # in its own terminal
npx tsc --noEmit && node bench/smoke.mjs
./bench/run-all.sh > results/run-all.log 2>&1     # faults, latency, apply, burst, sync
./bench/run-rest2.sh > results/run-rest2.log 2>&1  # in-worker burst, sync, sizes, audit
```

To run Auth, see `auth/README.md`. To run the facts probes:
`cd facts/probes && npm i && node run.mjs <fts|pitr|deleteAll|limits|ws>`.

## Sources

- Baseline: `origin/research/alchemy-domain-vs-sync:research/alchemy-domain-vs-sync.md`,
  "Measurements".
- Today's design: `docs/design/11-live-sync.md`, `docs/design/02-audit-chain.md`,
  `apps/api/src/auth.ts:4-8` (atomic audit rule),
  `apps/runtime/src/case-runtime.ts` (capture tables in DO SQLite),
  `infra/src/database.ts:1-5` (a self-hosted install brings its own Postgres).
- Better Auth on D1: `auth/FINDINGS.md` and `auth/results/*.json`.
- Cloudflare limits, pricing, PITR, deleteAll, jurisdictions, WebSockets,
  Basin, Analytics Engine, Autumn and sync engines: `facts/FACTS.md` (every row
  has its URL and read date) and `facts/results/*.json`.
