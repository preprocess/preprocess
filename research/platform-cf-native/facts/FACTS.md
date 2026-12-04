# Cloudflare-native platform facts (spike, no Postgres)

Every row has a fact, a value, a source and whether a local probe confirmed it. Docs were read 2026-12-04 unless a row says otherwise. Anything not confirmed is marked **unverified**, and "unknown" means no source was found. Local probe results come from local workerd and describe local enforcement only. Production can differ.

## Probe environment

| Item | Value |
|---|---|
| Machine | nproc 4, AMD EPYC, x86_64, Linux, Node v24.22.3 |
| Packages | miniflare 4.20260730.0 (its workerd 1.20260730.1), wrangler 4.171.0 (installed, bundles workerd 1.20261201.1) |
| Compat date | 2026-07-30 (deleteAll also at 2026-02-23) |
| Method | Miniflare `dispatchFetch` -> Worker -> DO RPC, one request per measured call, wall time in Node (`process.hrtime`). The no-op RPC baseline is p50 1.5 ms / p95 2.13 ms (n=200), so roughly 1.5 ms of every query time is harness overhead. |
| Runs | FTS: 4 runs (fts5.json, fts5-run1..3.json). Other probes: 1 run each. |
| Not usable | miniflare 5.20261201.0-beta rejects the miniflare-4 option shape (`ERR_VALIDATION: Unrecognized keys: "modules", "scriptPath", ...`) |
| Reproduce | `cd probes && npm i && node run.mjs <fts|pitr|deleteAll|limits|ws>`; `RUN=n` names `results/fts5-runN.json` |

## 1. FTS5 in DO SQLite (local probe)

Schema: `cases(id, case_id, title, agent_slug, status, created_at, answer)` plus an external-content FTS5 table `cases_fts(title, agent_slug, answer, content='cases')`. Queries use `... JOIN cases ... WHERE cases_fts MATCH ? ORDER BY rank LIMIT 20`. The synthetic corpus is about 587 bytes per row on disk. Each value below is the range across the 4 runs.

| Measure | 10k rows | 100k rows |
|---|---|---|
| Insert, no FTS | 150–174 ms (57.6k–66.5k rows/s) | 1,178–1,249 ms (80k–85k rows/s) |
| DB size, no FTS | 5,877,760 B | 58,658,816 B |
| FTS `rebuild` (unicode61) | 83–91 ms | 1,128–1,191 ms |
| FTS size overhead | +2.81 MB (+47.7%) | +34.98 MB (+59.6%) |
| `optimize` | 42 ms | 361–388 ms |
| Insert with FTS sync triggers | 620–631 ms (3.97x slower than without) | 7,353–7,586 ms (13.2k–13.6k rows/s, 5.9–6.4x slower) |
| 200 MATCH queries, overall p50 / p95 / max | 2.1–3.1 / 5.0–9.8 / 15–22 ms | 2.9–3.8 / 26.0–27.7 / 140–145 ms |
| MATCH, term in ~all rows (ranked, LIMIT 20), p50 / p95 | 3.3 / 8.3 ms (run 0) | 13.3–16.9 / 75.9–81.9 ms |
| MATCH, prefix `abc*`, p50 / p95 | 3.3 / 14.9 ms (run 0) | 14.6–15.2 / 35–53 ms |
| MATCH, rare term, p50 / p95 | 1.4 / 2.2 ms (run 0) | 2.1–3.1 / 3.7–6.7 ms |
| MATCH, 2-term AND, p50 / p95 | 1.5 / 3.7 ms (run 0) | 2.4–3.5 / 3.9–5.5 ms |
| `count(*)` MATCH, p50 / p95 | 1.2–2.3 / 2.1–2.9 ms | 1.6–2.5 / 3.7–5.9 ms |
| Trigram index build | 500–535 ms, +331% size | 6,654–7,258 ms, 58.7 -> 261.0 MB (+344.9%) |
| Trigram substring MATCH, p50 / p95 | 2.6–3.6 / 7.3–8.2 ms | 10.2–11.9 / 51–65 ms |
| LIKE `%x%` accelerated by trigram, p50 / p95 | 2.4–2.8 / 3.8–4.9 ms | 1.9–3.3 / 2.9–5.5 ms |
| LIKE `%x%` with no index, LIMIT 20, p50 / p95 | 1.3–3.1 / 2.2–5.2 ms | 1.7–3.1 / 2.7–5.7 ms (stops early at 20 hits, so this is not a full scan) |

Other FTS and SQL facts:

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| FTS5, trigram tokenizer and porter tokenizer work in DO SQLite | yes | results/limits.json, fts5.json | yes |
| FTS5 and trigram work in local D1 | yes | results/limits.json | yes |
| FTS4 and R-Tree in DO SQLite | not authorized (SQLITE_AUTH) | results/limits.json | yes |
| JSON and math functions | work | results/limits.json | yes |
| `sqlite_version()`, `PRAGMA page_size/page_count/compile_options/journal_mode`, `ATTACH` | not authorized | results/fts5.json, limits.json | yes |
| `VACUUM` | fails: "cannot VACUUM from within a transaction" | results/fts5.json | yes |
| `PRAGMA incremental_vacuum` | SQLITE_AUTH | results/fts5.json | yes |
| Dropping the FTS table | databaseSize drops back to the pre-FTS size (5,877,760 B at 10k; 58,658,816 B at 100k), so freed pages are reflected without VACUUM | results/fts5.json | yes (local) |
| SQL `BEGIN` / `SAVEPOINT` | rejected; must use `storage.transaction()` / `transactionSync()` | results/limits.json | yes |
| Trigram `case_sensitive 1 remove_diacritics 1` together | constructor error (an SQLite rule, not a Cloudflare limit) | results/limits.json | yes |
| Exporting a D1 database that has virtual (FTS5) tables | "Export is not supported for virtual tables, including databases with virtual tables"; a running export "will block other database requests" | https://developers.cloudflare.com/d1/best-practices/import-export-data/ read 2026-12-04 | no |

## 2. Backup, export and PITR

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| DO PITR window | "any point in the past 30 days", SQL + KV data, SQLite-backed only | https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ (lines 58, 402) read 2026-12-04 | no |
| PITR API | `getCurrentBookmark()`, `getBookmarkForTime(ts)`, `onNextSessionRestoreBookmark(b)` then `ctx.abort()`; restore returns an undo bookmark | same page, lines 406–424 | partly |
| PITR locally | all 3 methods exist. `getCurrentBookmark` returns `00000000-...`. The other two throw "This Durable Object's storage back-end does not implement point-in-time recovery." | results/pitr.json | yes: **PITR cannot be tested locally** |
| Official DO export | none GA. cloudflare/cf PR #513 `cf durable-objects export` (streams a zip of main.sqlite + WAL) was auto-closed, reopened, then closed as stale 2026-11-23, not merged; it said "The export endpoint is not live in production yet" | https://github.com/cloudflare/cf/issues/513 read 2026-12-04 | no |
| D1 Time Travel | 30 days Paid / 7 days Free; 10 restores per 10 min per DB | https://developers.cloudflare.com/d1/platform/limits/, https://developers.cloudflare.com/d1/reference/time-travel/ read 2026-12-04 | no |
| D1 bookmark locally | `withSession()` returns a bookmark (`00000000-00000005-...`) | results/limits.json | yes |
| `wrangler d1 export` | full DB / `--table` / `--no-data` / `--no-schema`; virtual tables unsupported; blocks other requests | https://developers.cloudflare.com/d1/best-practices/import-export-data/ read 2026-12-04 | no |
| Self-hosted DOs | workerd clustering (experimental, 2026-12-03): several workerd instances share one bucket with conditional writes (R2, S3, GCS) and persist each DO's SQLite there; one leader per object; reads `wrangler.json(c)` | https://developers.cloudflare.com/changelog/post/2026-12-03-workerd-self-hosted-durable-objects/ read 2026-12-04 | no |

**Hand-written DO -> R2 export (design, not built or run: unverified).** Inside the DO, list tables from `sqlite_master` and skip FTS shadow tables (`*_fts_*`), virtual tables and `_cf_*`. Page through each table with `WHERE rowid > ? ORDER BY rowid LIMIT n`. Write NDJSON (or SQL `INSERT`s) to R2 as a multipart upload. Every part except the last must be at least 5 MiB, and an upload can have at most 10,000 parts. Run it in alarm-driven chunks: an alarm has a 15-minute wall time, and CPU is 30 s by default, configurable to 5 min. An isolate has 128 MB of memory. Rebuild FTS on import.

Limits and costs, from https://developers.cloudflare.com/durable-objects/platform/limits/, https://developers.cloudflare.com/durable-objects/platform/pricing/ and https://developers.cloudflare.com/r2/pricing/ (read 2026-12-04):

- Every exported row bills as 1 row read: Paid includes 25 billion/month, then $0.001 per million.
- Each part PUT and the complete call is an R2 Class A operation at $4.50 per million.
- R2 storage costs $0.015 per GB-month.

A chunked export is not a single snapshot unless writes pause or the export records `getCurrentBookmark()` and accepts drift. That is a design note, not tested.

## 3. Tenant deletion: deleteAll

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| deleteAll on SQLite backend | removes SQL data and KV data | https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ read 2026-12-04 | yes |
| deleteAll also deletes the alarm | only with compat flag `delete_all_deletes_alarm`, which is the default as of compat date **2026-02-24**. Before that date the alarm survives and needs `deleteAlarm()`. Applies to KV- and SQLite-backed objects. | https://developers.cloudflare.com/workers/configuration/compatibility-flags/ (line 752) read 2026-12-04 | yes |
| Probe at compat 2026-07-30 | before: 512,000 B, alarm set, 10 KV keys. After: tables [], 4,096 B, alarm null, 0 keys. Reuse works (8,192 B). | results/deleteall.json | yes |
| Probe at compat 2026-02-23 | after: tables [_cf_METADATA], 8,192 B, **alarm still set**, 0 keys. Reuse works. | results/deleteall.json | yes |
| Storage billing after delete | "billed for stored data until the data is removed. Once the data is removed, the object will be cleaned up automatically" | https://developers.cloudflare.com/durable-objects/platform/pricing/ footnote 5 read 2026-12-04 | no |
| Deletes are billed | each delete counts as rows written; each `setAlarm()` is 1 row written | same, footnotes 3–4 | no |

## 4. SQL limits

| Limit | DO SQLite (docs) | DO local probe | D1 (docs) | D1 local probe |
|---|---|---|---|---|
| Columns per table | 100 | 100 ok, 101 fails | 100 | n/a |
| Bound params per query | 100 | 100 ok, 101 fails ("too many SQL variables") | 100 | 100 ok, 101 fails |
| Statement length | 100 KB | 100,000 B ok, 100,001 fails (SQLITE_TOOBIG) | 100,000 B | n/a |
| String / BLOB / row size | **8 MB** | 2,097,153 B accepted (8 MB not probed) | 2,000,000 B | n/a |
| KV key + value | combined ≤ 8 MB (SQLite backend) | 2,049 B key and 2 MB value accepted | n/a | n/a |
| Queries per invocation | n/a | n/a | 1,000 Paid / 50 Free | n/a |
| Query duration | n/a | n/a | 30 s | n/a |
| Result size | n/a | n/a | 50 MB | n/a |
| Compound SELECT terms | n/a | n/a | 5 | n/a |
| LIKE/GLOB pattern | n/a | n/a | 50 bytes | n/a |

Sources: https://developers.cloudflare.com/durable-objects/platform/limits/ (lines 35–51) and https://developers.cloudflare.com/d1/platform/limits/ (lines 22–40), read 2026-12-04. Local results are in results/limits.json.

## 5. Storage limits and billing

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| Storage per DO (SQLite) | 10 GB Paid; 1 GB Free (writes then fail) | https://developers.cloudflare.com/durable-objects/platform/limits/ (lines 34, 125, 151) read 2026-12-04 | no |
| Storage per account (DO SQLite) | unlimited Paid / 5 GB Free | same, line 32 | no |
| GB definition | 1 GB = 1,000,000,000 bytes | same | no |
| DO classes per account | 500 Paid / 100 Free | same, line 31 | no |
| Soft limit per object | 1,000 requests/s | same, line 113 | no |
| DO SQLite storage billing | enabled January 2026, target 2026-01-07. Pricing: 5 GB-month included, then $0.20/GB-month. Free: 5 GB total. | https://developers.cloudflare.com/changelog/post/2025-12-12-durable-objects-sqlite-storage-billing/, https://developers.cloudflare.com/durable-objects/platform/pricing/ read 2026-12-04 | no |
| DO rows read / written | Paid: 25B/month incl. + $0.001/M; 50M/month incl. + $1.00/M. Free: 5M/day; 100k/day | https://developers.cloudflare.com/durable-objects/platform/pricing/ read 2026-12-04 | no |
| DO requests / duration | Paid: 1M/month + $0.15/M; 400k GB-s + $12.50/M GB-s. Free: 100k/day; 13k GB-s/day. Billed at 128 MB regardless of use. | same | no |
| KV backend for DO | Paid only, and only for accounts that already have a KV-backed namespace | same, line 27 | no |
| D1 | 10 GB/DB Paid, 500 MB Free; 1 TB/account Paid, 5 GB Free; 1,000,000 DBs Paid (first 100k incl., $0.10/month each beyond), 10 Free | https://developers.cloudflare.com/d1/platform/limits/ read 2026-12-04 | no |
| D1 rows | Free 5M read/day; Paid 25B/month incl. + $0.001/M | https://developers.cloudflare.com/d1/platform/pricing/ read 2026-12-04 | no |

## 6. Data location

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| DO jurisdictions | `eu`, `fedramp` (FedRAMP-Moderate) | https://developers.cloudflare.com/durable-objects/reference/data-location/ read 2026-12-04 | no |
| How set | per namespace view: `env.NS.jurisdiction("eu")`. One namespace binding can serve objects in several jurisdictions: the same name maps to different IDs per jurisdiction, and an unscoped namespace raises no error. | same, lines 30–61 | no |
| Leakage | the DurableObjectId "will be logged outside of the specified jurisdiction for billing and debugging" | same, line 28 | no |
| `ctx.id.jurisdiction` | readable inside the object; in alarm handlers only for alarms scheduled on or after 2026-03-15 | same, line 73 | no |
| locationHint values | wnam, enam, sam, weur, eeur, apac, apac-ne, apac-se, oc, afr, me; best effort; objects don't move after creation | same, lines 79–117 | no |
| D1 jurisdiction | `eu`, `fedramp`; set only at creation; jurisdiction overrides a location hint | https://developers.cloudflare.com/d1/configuration/data-location/ read 2026-12-04 | no |
| Plan restrictions on jurisdictions | unknown (none stated on either page) | — | — |

## 7. WebSockets (hibernation), throughput and deploys

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| Max hibernatable WebSockets per DO | 32,768 | https://developers.cloudflare.com/durable-objects/api/state/ (line 155) read 2026-12-04 | no |
| Tags per socket | at most 10, each ≤ 256 characters | same, line 160 | yes: 11 tags and a 257-char tag are rejected |
| serializeAttachment max | 16,384 bytes serialized | https://developers.cloudflare.com/durable-objects/best-practices/websockets/ read 2026-12-04 | yes: a 16,000-char string passes; 16,384 chars fails because serialization adds 12 B |
| Received message size | 32 MiB | https://developers.cloudflare.com/durable-objects/platform/limits/ read 2026-12-04 | yes: 33,554,432 B accepted, +1 closes the socket with 1009 "Message is too large" |
| Outgoing DO -> client | 33,554,433 B delivered locally | results/websocket.json | yes (local) |
| setWebSocketAutoResponse | replies without waking the object; not billed as duration | https://developers.cloudflare.com/durable-objects/platform/pricing/ footnote 3 read 2026-12-04 | yes: "pong" returned |
| Billing while hibernated | no duration charge when idle and eligible for hibernation. Incoming WS messages bill at 20:1 as requests; outgoing messages and protocol pings are free. | same, lines 38, 66 | no |
| When an object hibernates | after 10 s idle with no timers and no in-flight work; sockets stay connected | https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/ read 2026-12-04 | no |
| Deploys | code updates are deferred up to 300 s by default (`max_delay` up to 86,400 s), then the object resets; `--durable-objects-code-update-mode immediate` resets at once. Whether a reset closes hibernated sockets is **not stated: unknown**. | https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/ read 2026-12-04 | no |
| Overload errors | "Too many requests queued", "Too much data queued", "Requests queued for too long", "Too many requests for the same object within a 10 second window"; check `.overloaded` before retrying | https://developers.cloudflare.com/durable-objects/observability/troubleshooting/ read 2026-12-04 | no |
| CPU | 30 s per request/WS message (reset per message), configurable to 5 min via `limits.cpu_ms` | https://developers.cloudflare.com/durable-objects/platform/limits/ read 2026-12-04 | no |

## 8. D1 replication, Analytics Engine and Basin

| Fact | Value | Source | Verified locally |
|---|---|---|---|
| D1 read replication | needs Sessions API (`withSession`); a replica is created in every supported region; no extra cost (same rows read/written billing). The linked blog is titled "d1-read-replication-beta"; GA status is **unverified**. | https://developers.cloudflare.com/d1/best-practices/read-replication/ read 2026-12-04 | session bookmark only |
| AE per data point | ≤ 20 blobs, 20 doubles, 1 index (≤ 96 B); blobs ≤ 16 KB total per point | https://developers.cloudflare.com/analytics/analytics-engine/limits/ read 2026-12-04 | no |
| AE per invocation | ≤ 250 data points | same | no |
| AE retention | 3 months | same | no |
| AE sampling | weighted adaptive sampling; use `_sample_interval` | https://developers.cloudflare.com/analytics/analytics-engine/sampling/ read 2026-12-04 | no |
| AE SQL | single table only; "UNION, JOIN etc. are not currently supported" | https://developers.cloudflare.com/analytics/analytics-engine/sql-reference/statements/ (line 138) read 2026-12-04 | no |
| AE pricing | Paid: 10M points/month + $0.25/M, 1M queries + $1.00/M. Free: 100k points/day, 10k queries/day. "Currently, you will not be billed." | https://developers.cloudflare.com/analytics/analytics-engine/pricing/ read 2026-12-04 | no |
| Basin (formerly Data Platform) | Pipelines, Catalog and SQL are GA (were Pipelines, R2 Data Catalog, R2 SQL); Iceberg on R2 | https://developers.cloudflare.com/basin/, https://developers.cloudflare.com/basin-sql/, https://developers.cloudflare.com/basin-catalog/ read 2026-12-04 | no |
| Basin SQL features | JOINs (all types), CTEs, subqueries, window functions (inline OVER), QUALIFY, UNION/INTERSECT/EXCEPT, approx aggregates. Unsupported: named WINDOW, UNNEST/PIVOT, LATERAL, ILIKE. | https://developers.cloudflare.com/basin-sql/reference/limitations-best-practices/ read 2026-12-04 | no |
| Basin SQL pricing | 10 GB scanned/month incl., $2.50/TB; 10 MB minimum per query | https://developers.cloudflare.com/basin-sql/platform/pricing/ read 2026-12-04 | no |
| Basin Catalog pricing | 1M ops/month incl., then $9/M; compaction 10 GB incl., then $0.005/GB | https://developers.cloudflare.com/basin-catalog/platform/pricing/ read 2026-12-04 | no |

## 9. Autumn (billing and metering)

| Fact | Value | Source |
|---|---|---|
| track | `POST /v1/balances.track`: customer_id, feature_id or event_name, entity_id, value (negative credits back), properties, **timestamp (ms, backdating allowed)**, overflow mode cap/overflow. Queued by default (202, balance null); `async:false` returns the balance at lower rate limits. The customer must already exist. | https://docs.useautumn.com/api-reference/core/track.md, /documentation/customers/tracking-usage read 2026-12-04 |
| Idempotency | key dedupes for 24 h; a duplicate gets 409 `duplicate_idempotency_key` | track.md read 2026-12-04 |
| check | `POST /v1/balances.check` returns allowed and balance; `send_event:true` is an atomic check+track; `lock` reserves units with `balances.finalize` (auto-confirm after 24 h) | https://docs.useautumn.com/api-reference/core/check.md read 2026-12-04 |
| events.list | filter by customer, entity, feature, time range; page size default 50, max 5,000; cursor; returns per-event deductions | https://docs.useautumn.com/api-reference/events/listEvents read 2026-12-04 |
| events.query | read-only ClickHouse SQL over raw events and hourly/daily/monthly rollups; **disabled by default** (ask support) | https://docs.useautumn.com/documentation/query-events-with-sql.md read 2026-12-04 |
| Rate limits | check and track: 10,000 req/s per customer; events list/aggregate/query: 5 req/s per customer; billing ops: 30/min per customer; check and track are "never shed" (fail-open) | https://docs.useautumn.com/documentation/rate-limits.md read 2026-12-04 |
| Edge cache | Pro plan; runs in your own AWS/GCP; answers check and records track locally | https://docs.useautumn.com/documentation/edge-cache.md read 2026-12-04 |
| Webhooks | `billing.updated` (activated, scheduled, updated, expired); not usage events | https://docs.useautumn.com/documentation/webhooks.md read 2026-12-04 |
| Raw event retention | unknown | — |
| License and self-host | Apache-2.0 (LICENSE in useautumn/autumn); self-host needs bun + Postgres + Stripe per third-party summaries, and the repo points self-hosters to Discord. **Unverified.** events.query depends on ClickHouse, so a self-hosted Autumn may lack it. **Unverified.** | github.com/useautumn/autumn LICENSE (search result), gittrend.io/repo/useautumn/autumn read 2026-12-04 |

Recommendation (my reading of the facts above, not tested):

| Need | Source of truth | Why | Self-hosted install |
|---|---|---|---|
| Usage dashboards in our app | our own store (per-tenant DO SQLite rollups, or AE for high-volume series) | Autumn events APIs allow 5 req/s per customer and events.query is off by default; AE retention is 3 months and AE has no JOINs | same code, no Autumn |
| Real-time metering and entitlement checks | Autumn `check`/`track` (with `send_event` or locks) | 10k req/s per customer, fail-open, idempotent | entitlements come from license/config; no metering calls |
| Billing feed to Stripe | Autumn | it owns plans, balances and the Stripe sync | not applicable |
| Admin lookups ("what did tenant X use on day Y") | our store, with Autumn events.list as a cross-check | our own data, no rate limit, and it survives an Autumn outage | our store |

## 10. Sync engines: what the client holds

| System | How it decides what is local | Source |
|---|---|---|
| Linear (LSE) | Each model has a `loadStrategy`: `instant` (in bootstrap), `lazy` (all at once when first needed), `partial` (a subset fetched on demand), `explicitlyRequested`, `local`. Bootstrap is full, partial or local. "Partial indexes" let the client fetch by a foreign key (`assigneeId-<id>`, `issue.cycleId-<id>`) with nested references. A global `lastSyncId` versions every change; delta packets carry it; `firstSyncId` marks the bootstrap point. Sync groups (user/team) decide which deltas a client receives. IndexedDB is the store. | https://github.com/wzhudev/reverse-linear-sync-engine (README lines 157–164, 365–501, 773–840) read 2026-12-04. The talk at https://linear.app/now/scaling-the-linear-sync-engine is a video; I didn't transcribe it. |
| Zero (Rocicorp) | query-driven: the client registers named queries; the server resolves them to ZQL with permissions. Queries stay cached after use for a TTL that only ticks while the app runs (default 5 m; `preload()` defaults to `ttl:'none'` but runs for the whole session). A "cached" result renders offline before the server confirms it. | https://zero.rocicorp.dev/docs/queries read 2026-12-04 |
| Electric | shapes: one table + where + columns, with subqueries for auth. `log:'changes_only'` skips the initial snapshot. `requestSnapshot({where, orderBy, limit, offset})` loads pages on demand and dedupes them against the live stream. | https://electric.ax/docs/sync/guides/shapes read 2026-12-04 |
| TanStack DB | `syncMode`: eager (whole collection; <10k mostly static rows), on-demand (a live query's predicate becomes the API call; >50k rows, search), progressive (subset first, full set in the background) | TanStack/db docs/overview.md lines 126–144 read 2026-12-04 |
| Figma, Notion | not researched in depth: **unknown** | — |

Proposed strategy (a proposal, not tested):

1. **Eager.** Open cases, plus everything updated in the last N days, plus small reference tables (agents, users, statuses). This is Linear's `instant` and TanStack's eager mode.
2. **On demand.** Older cases and full message/event bodies load as paged subsets keyed by indexed foreign keys (agent, status, date range), like Linear's partial indexes and Electric's `requestSnapshot`. They stay local for a TTL, as in Zero.
3. **Search and counts over data the client doesn't hold.** Ask the tenant DO: FTS5 queries were single-digit ms p50 locally at 100k rows, and `count(*)` MATCH was 1.6–2.5 ms p50. Mark such results as "server" until their rows are synced.
4. **Versioning.** Each tenant DO keeps a per-tenant monotonically increasing change id (Linear's `lastSyncId`, but per tenant rather than global). Deltas carry it. A client reconnects with its last id and does a full re-bootstrap when the gap is outside the DO's retained change log.

## 11. Plan availability

| Product | Free | Paid | Source |
|---|---|---|---|
| DO (SQLite) | yes: 5 GB total, 1 GB/object, daily limits | yes: 10 GB/object, unlimited account | DO pricing and limits read 2026-12-04 |
| DO KV backend | no | only for accounts that already have one | DO pricing read 2026-12-04 |
| DO PITR | unknown per plan (30-day window stated with no plan split) | yes | sqlite-storage-api read 2026-12-04 |
| WS hibernation | wherever DO is available | yes | DO pricing read 2026-12-04 |
| D1 | yes: 10 DBs, 500 MB, 7-day Time Travel | yes: 1M DBs, 10 GB, 30 days | D1 limits read 2026-12-04 |
| D1 read replication | unknown per plan | yes, no extra cost | read-replication read 2026-12-04 |
| KV | yes: 100k reads/day, 1k writes/day, 1 GB | unlimited | https://developers.cloudflare.com/kv/platform/limits/ read 2026-12-04 |
| R2 | 10 GB-month, 1M Class A, 10M Class B | $0.015/GB-month | https://developers.cloudflare.com/r2/pricing/ read 2026-12-04 |
| R2 bucket locks | unknown per plan | yes (rules via dashboard, `wrangler r2 bucket lock`, API) | https://developers.cloudflare.com/r2/buckets/bucket-locks/ read 2026-12-04 |
| Workflows | yes: 10 ms CPU/step, 100 concurrent, 3-day state retention | yes: 50k concurrent, 7 days (up to 30) | https://developers.cloudflare.com/workflows/reference/limits/ read 2026-12-04 |
| Queues | yes (24 h retention, fixed) | yes | https://developers.cloudflare.com/queues/platform/limits/ read 2026-12-04 |
| Basin Pipelines | no | yes ("Available on Workers Paid plan") | https://developers.cloudflare.com/basin-pipelines/ read 2026-12-04 |
| Basin Catalog / SQL | needs an R2 subscription and a linked payment card | yes | Basin pricing pages read 2026-12-04 |
| Analytics Engine | yes (100k points/day) | yes; not billed currently | AE pricing read 2026-12-04 |
| Hyperdrive | yes (limited, daily reset) | yes | https://developers.cloudflare.com/hyperdrive/platform/pricing/ read 2026-12-04 |
| Enterprise-only items | none found; AE billing for Enterprise goes through the account team | AE pricing read 2026-12-04 |

Alchemy (@alchemy.run/cloudflare@2.0.0-beta.87 src/) support, read from the installed package:

| Resource | Supported | Where |
|---|---|---|
| D1 | yes; `readReplication: {mode}`, `jurisdiction`, `primaryLocationHint`, `migrationsDir`/`migrationsTable`; also Clone/Export/Import | D1/Database.ts:65,72,79,134–135; D1/ExportDatabase.ts |
| DO storage | `storage: "sqlite" | "legacy-kv"`, default `"sqlite"`; SQL migrations helpers | Workers/DurableObject.ts:60,333–335; Workers/SqlMigrations.ts |
| KV | yes | KV/Namespace.ts |
| R2 bucket lock rules | yes, `locks?: BucketLockRule[]` | R2/Bucket.ts:253 |
| R2 Data Catalog | yes | R2/DataCatalog.ts |
| Basin tables | yes (schema, maintenance/compaction, delete policy retain/drop/purge) | Basin/Table.ts:138–179 |
| Pipelines | directory present | src/Pipelines/ |
| Analytics Engine dataset | yes | AnalyticsEngine/Dataset.ts |
| Queues, Workflows | directories present | src/Queues/, src/Workflows/ |
| DO jurisdiction | a runtime API (`env.NS.jurisdiction()`), so no infra field is needed | — |

## Open items

- Whether hibernated WebSockets survive a DO code-update reset: unknown.
- DO PITR on the Free plan, D1 read replication per plan, R2 bucket lock per plan: unknown.
- Autumn self-hosting requirements and raw event retention: unverified or unknown.
- The 8 MB DO row limit was not probed locally; 2 MB+1 was accepted.
- Linear talk contents: not transcribed.
