# Findings: Better Auth on D1

Spike date 2026-12-04. All runs are local (wrangler dev / workerd, local D1, KV and Durable Objects). Machine: nproc 4, AMD EPYC (x64), Node v24.22.3. Raw results are in \`results/flows.json\`, \`results/bench.json\` and \`results/bench-perreq-novalidate.json\`.

**Verdict.** Better Auth 1.7.29 runs on D1 for everything except SCIM: magic-link sign-up, sessions over cookie and bearer, organizations, invitations, org API keys, OIDC SSO registration and the device flow all pass. SCIM refuses to run on D1. A multi-step auth action is also not atomic on D1. An organization can be committed without its owner membership. An action and its audit event cannot commit "together or not at all" as \`apps/api/src/auth.ts:4-8\` requires today.

## Versions (npm, checked 2026-12-04)

| Package | Version used | Note |
| --- | --- | --- |
| better-auth | 1.7.29 | latest. The beta tag is 1.8.0-beta.12 (not used). Production pins 1.7.27. |
| @better-auth/api-key, sso, scim | 1.7.29 | |
| @better-auth/kysely-adapter, drizzle-adapter | 1.7.29 | dependencies of better-auth |
| auth (CLI) | 1.7.29 | \`@better-auth/cli\` on npm is stale at 1.4.21, so the \`auth\` package is used instead |
| wrangler | 4.171.0 | |
| workerd | 1.20261201.1 | |
| drizzle-orm | 0.45.4 | used only by the \`drizzle\` variant |

## Q1. The D1 path

The idiomatic path is to pass the binding directly: \`betterAuth({ database: env.DB })\`. Better Auth detects a D1 binding and uses its own Kysely \`D1SqliteDialect\`:

- Detection: \`@better-auth/kysely-adapter@1.7.29 dist/index.mjs:103\`, \`if ("batch" in db && "exec" in db && "prepare" in db)\`. The dialect is in \`dist/d1-sqlite-dialect-CFQyWgtB.mjs\`.
- The same branch sets \`transaction = false\` at \`index.mjs:107\`. The dialect's \`beginTransaction\`, \`commitTransaction\` and \`rollbackTransaction\` all throw "D1 does not support interactive transactions. Use the D1 batch() API instead." (\`d1-sqlite-dialect-CFQyWgtB.mjs:52-60\`).
- \`better-auth/minimal\` cannot take a raw binding. \`better-auth@1.7.29 dist/context/init-minimal.mjs:7\` throws "Direct database connection requires Kysely…", so the spike imports \`better-auth\`.
- The 1.5 release post says that "D1 does not support interactive transactions — Better Auth uses D1's \`batch()\` API for atomicity instead" (https://better-auth.com/blog/1-5, read 2026-12-04). **In 1.7.29 this does not hold for auth actions.** The adapter calls \`batch()\` only for schema and index introspection (\`d1-sqlite-dialect-CFQyWgtB.mjs:10,19,98,107\`). \`adapter.transaction()\` falls back to running the callback as-is when the adapter has no transaction (\`@better-auth/core@1.7.29 dist/db/adapter/factory.mjs:425-431\`, \`createAsIsTransaction\`). Each statement commits on its own. The fault test under Q6 shows the result.

## Q2. Migrations

- \`npx auth migrate\` cannot target D1. It fails with "Only kysely adapter is supported for migrations" after "Could not determine database type, defaulting to sqlite".
- What works: \`auth.cli.ts\` points the CLI at an in-memory \`node:sqlite\` \`DatabaseSync\`. \`npx auth generate --config auth.cli.ts --output generated/kysely-sqlite.sql -y\` writes 102 lines of SQLite DDL. That file is copied to \`migrations/0001_better_auth.sql\`, and \`wrangler d1 migrations apply --local\` applies it together with \`0002_audit_outbox.sql\` ("53 commands executed successfully"). In practice: generate SQL with the CLI, then ship it as a numbered wrangler or Alchemy D1 migration. Expand/contract review stays manual, as it is today.
- Stored encodings (\`results/flows.json\` \`storedTypes\`): dates are ISO-8601 text (\`typeof(createdAt)\` = \`text\`, for example \`2026-12-04T04:45:24.298Z\`, even though the DDL declares \`date\`). Booleans are \`integer\` 0/1. JSON fields (\`apikey.metadata\`, \`ssoProvider.oidcConfig\`) are JSON strings in \`text\` columns.
- The Drizzle schema must be generated with \`camelCase: true\` (\`auth.cli.drizzle.ts\`) to match these tables. The default Drizzle output uses snake_case and \`timestamp_ms\` integers, which would not read the rows the Kysely path writes.
- Schema validation: on its first use, each \`betterAuth()\` instance introspects the database (\`advanced.database.validateSchema\`, default \`true\`; \`@better-auth/core@1.7.29 dist/types/init-options.d.mts:399-410\`). On D1 this costs 26 extra queries: \`sqlite_master\`, 23 × \`pragma_table_info\`, and 2 batched \`PRAGMA index_list\` (captured with \`x-debug-sql\`). See Q4 for why this matters.

## Q3. End-to-end flows (\`scripts/flows.mjs\`, plain variant)

Sign-up uses a **magic link**. The token is captured in \`sendMagicLink\` into KV, and \`emailAndPassword\` stays disabled, as in production.

| Step | Result | HTTP | D1 queries |
| --- | --- | --- | --- |
| Magic link sent (first request, includes the schema check) | yes | 200 | 27 |
| Magic-link verify creates user + session (sign-up) | yes | 302, \`set-auth-token\` present | 9 |
| get-session by cookie | yes | 200 | 2 |
| get-session by bearer (\`bearer\` plugin) | yes | 200 | 2 |
| Organization create | yes | 200 | 7 |
| Invite member | yes | 200 | 9 |
| Second user accepts invitation | yes | 200 | 8 |
| List members (2) | yes | 200 | 7 |
| Org API key create (\`references: "organization"\`) | yes | 200 | 5 |
| API key verify (\`auth.api.verifyApiKey\`) | yes | 200 | 3 |
| SSO register (OIDC, dummy endpoints, \`skipDiscovery\`) | yes | 200 | 7 |
| Device code / GET /device claim / approve / token | yes | 200 ×4 | 1 / 4 / 4 / 5 |
| SCIM token generate, D1 Kysely | **no** | 500 \`SCIM_REQUIRES_NATIVE_TRANSACTIONS\` | 0 |
| SCIM create user, D1 Kysely | **no** | 501 | 0 |
| SCIM token generate, drizzle-orm/d1 with \`transaction: true\` | **no** | 500 "Failed query: begin" | 2 |

### SCIM and transactions

- \`@better-auth/scim@1.7.29 dist/index.mjs:1574-1577\`: \`supportsNativeSCIMTransactions\` requires \`typeof adapter.options?.adapterConfig.transaction === "function"\`. \`assertNativeSCIMTransactions\` (\`:1579\`) is called on every SCIM write path (\`:2079, :2383, :2981, :3047, :3074, :3130\`), and the route answers 501 (\`:1349\`). At startup Better Auth logs: "The scim plugin requires a database adapter with native transaction support. SCIM routes and SCIM connection changes will return 501."
- A Drizzle adapter with \`transaction: true\` passes that check (\`@better-auth/drizzle-adapter@1.7.29 dist/index.mjs:565\`), but \`drizzle-orm@0.45.4 d1/session.js:65-71\` sends raw \`begin\`/\`commit\`/\`rollback\` and \`:79-81\` sends \`savepoint\`. D1 rejects all of them. \`results/flows.json\` \`rawBegin\` shows \`begin\`, \`begin transaction\` and \`savepoint sp1\` each failing with "D1_ERROR: To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead…".
- The D1 docs say the same: D1 rejects transaction control statements in \`prepare()\`/\`exec()\`, and \`batch()\` runs its statements "in one SQLite transaction and commits them together" (https://developers.cloudflare.com/d1/worker-api/d1-database/, read 2026-12-04). A batch is fixed up front, so it cannot hold Better Auth's read-then-write callbacks.
- A Durable Object's SQLite does give interactive transactions. \`/spike/do-async-tx\` runs \`ctx.storage.transaction(async …)\` with awaits inside, then throws, and leaves \`rowsAfterThrow: 0\`. \`sql.exec("begin")\` is rejected there too, so a DO-backed adapter would have to implement \`transaction\` on top of \`ctx.storage.transaction\`.

**SCIM on D1: no.** Options, none of them built here:
1. Keep SCIM, or all of auth, on Postgres through Hyperdrive.
2. Put the auth database in a SQLite Durable Object behind a custom adapter whose \`transaction\` wraps \`ctx.storage.transaction\`. This means one write-serialized object, or sharding by organization, which the global user and session tables make hard.
3. A fake \`transaction\` function on D1 would pass the check without being atomic. Don't do this: it silently removes the guarantee SCIM asked for.

## Q4. Latency

**Method.** \`scripts/bench.mjs\` sends Node \`fetch\` requests to \`wrangler dev\` on 127.0.0.1 and measures the round trip seen by the client. For each variant and operation it runs 100 warmup calls, then 500 calls sequentially, then 500 calls from 10 concurrent clients. Per-call D1 query counts come from a Proxy on the D1 binding; secondary-storage (KV or DO) op counts come the same way. One run per configuration. All 9,500 measured calls in the main run returned 200. Times are in ms, shown as p50 / p95.

| Variant | Operation | Sequential | 10 concurrent | D1 / 2nd-storage ops per call |
| --- | --- | --- | --- | --- |
| baseline | noop HTTP | 2.18 / 3.43 | 8.06 / 16.95 | 0 / 0 |
| plain | get-session cookie | 7.52 / 10.56 | 25.29 / 45.46 | 2 / 0 |
| plain | get-session bearer | 6.37 / 9.56 | 27.90 / 40.79 | 2 / 0 |
| plain | API key verify | 8.36 / 11.20 | 33.97 / 53.94 | 3 / 0 |
| cookie (cookieCache 300 s) | get-session cookie | **4.24 / 5.70** | **15.49 / 24.21** | **0** / 0 |
| cookie | get-session bearer | 6.83 / 9.09 | 26.94 / 45.06 | 2 / 0 |
| cookie | API key verify | 8.64 / 10.53 | 45.78 / 59.70 | 3 / 0 |
| kv (secondaryStorage KV) | get-session cookie | 6.53 / 7.69 | 23.87 / 40.23 | 0 / 2 |
| kv | get-session bearer | 6.55 / 7.84 | 21.90 / 40.04 | 0 / 2 |
| kv | API key verify | 11.71 / 15.82 | 47.51 / 66.04 | 2 / 4 |
| do (secondaryStorage DO) | get-session cookie | 5.14 / 8.13 | 28.09 / 46.73 | 0 / 2 |
| do | get-session bearer | 5.50 / 8.13 | 25.60 / 40.95 | 0 / 2 |
| do | API key verify | 10.98 / 15.91 | 56.38 / 77.69 | 2 / 4 |
| perreq (\`betterAuth()\` per request) | get-session cookie | 14.22 / 20.99 | 66.31 / 98.00 | **28** / 0 |
| perreq | get-session bearer | 14.44 / 23.99 | 72.47 / 101.34 | 28 / 0 |
| perreq | API key verify | 15.43 / 23.32 | 76.32 / 118.60 | 29 / 0 |
| perreq-novalidate* | get-session cookie | 8.92 / 14.73 | 36.54 / 56.76 | 2 / 0 |
| perreq-novalidate* | get-session bearer | 8.87 / 14.84 | 37.81 / 50.86 | 2 / 0 |
| perreq-novalidate* | API key verify | 12.42 / 18.86 | 41.28 / 57.45 | 3 / 0 |

\* This variant ran separately. Its noop baseline was 3.19 / 6.09 sequential and 18.55 / 28.43 at 10 concurrent, so compare it against plain within about ±1 ms sequential and allow more variance at 10 concurrent.

How to read it:
- Local D1 is a SQLite file inside workerd with no network hop. These numbers measure Worker CPU plus query count; they do not measure production latency. In production every D1 query is a round trip to the primary, or to a replica if the Sessions API is used. **Queries per call is the number that carries over.**
- \`cookieCache\` is the only configuration that removes D1 from cookie session reads entirely (0 queries). Bearer and API-key paths are unaffected by it.
- Building \`betterAuth()\` per request, as production does today, makes every request pay the 26-query schema introspection. With \`validateSchema: false\` it falls back to the plain query count. On D1 the fix is either one instance per isolate or \`validateSchema: false\`. Production on Postgres/Drizzle may not pay this cost, because Drizzle validation reads local metadata (\`init-options.d.mts:401-403\`). Not measured here.
- With API keys in secondary storage (kv, do), the lookup leaves D1, but every verify still writes two D1 \`UPDATE apikey … returning *\` statements (\`lastRequest\`, \`updatedAt\`). That costs 2 rows written per verify ($1.00 per million rows written past the included 50M/month: https://developers.cloudflare.com/d1/platform/pricing/, read 2026-12-04). \`deferUpdates\` exists (\`@better-auth/api-key@1.7.29 dist/types-NU6BvcQ4.d.mts:427\`) but was not tested.
- The single global \`AuthStore\` object used by the do variant is the worst case for contention. A real design would shard by key.

### Secondary storage on KV is unsafe for Better Auth 1.7.29

The \`SecondaryStorage\` contract requires atomic \`getAndDelete\` and \`increment\` (\`@better-auth/core@1.7.29 dist/db/type.d.mts\`, around line 149). Verification tokens are consumed through \`getAndDelete\` (\`better-auth@1.7.29 dist/db/internal-adapter.mjs:878-899\`). KV has neither operation. Its docs say it "is not ideal for applications where you need support for atomic operations" and that changes "may take up to 60 seconds or more to be visible in other global network locations" (https://developers.cloudflare.com/kv/concepts/how-kv-works/, read 2026-12-04). The spike's KV shims (\`src/worker.ts:75-90\`) are get-then-delete and read-modify-write, so a magic link or device code can be redeemed twice under a race, and a revoked session can live on for up to about 60 s elsewhere. The kv variant therefore sets \`verification.storeInDatabase: true\`. A SQLite Durable Object (\`src/auth-store.ts\`) meets the contract. It hit "Cannot perform I/O on behalf of a different request" until the code fetched a fresh stub on every call.

## Q5. D1 facts that bear on auth (Cloudflare docs, all read 2026-12-04)

- Limits (https://developers.cloudflare.com/d1/platform/limits/): max database size 10 GB on Workers Paid; 1,000 queries per Worker invocation on Paid (50 on Free); 100 bound parameters per query; 2 MB max row/string/BLOB; 100 KB max SQL statement; 30 s max query duration; 100 columns per table.
- Throughput (same page): "Each individual D1 database is inherently single-threaded, and processes queries one at a time." At 1 ms per query that is at most 1,000 queries/s. Too many concurrent requests are queued and then answered with an "overloaded" error. D1 "is designed for horizontal scale out across multiple, smaller (10 GB) databases". A single global auth database therefore spends its whole query budget on session reads, which is the argument for cookieCache.
- Transactions (https://developers.cloudflare.com/d1/worker-api/d1-database/): only \`batch()\`, which runs in one SQLite transaction and commits all or nothing. Transaction control statements are rejected.
- Read replication (https://developers.cloudflare.com/d1/best-practices/read-replication/, page modified 2026-08-10): replicas are used only through the Sessions API (\`withSession\`), "otherwise all queries will continue to be executed only by the primary database". A session gives sequential consistency, including read-my-own-writes, through bookmarks, and a bookmark can be carried across requests (the docs use an \`x-d1-bookmark\` header). Replication has no extra cost; billing is by rows read and rows written. Better Auth does not call \`withSession\`, so using replicas would mean wrapping the binding ourselves. Not tested.
- Data location (https://developers.cloudflare.com/d1/configuration/data-location/): jurisdictions such as \`--jurisdiction=eu\` are set only at creation and cannot be changed later. They control where data is stored, not where Workers reach it from. This has to line up with \`PREPROCESS_REGION\`.
- Durable Object SQLite (https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/): \`sql.exec()\` cannot run \`BEGIN\` or \`SAVEPOINT\`. Use \`ctx.storage.transaction()\` or \`transactionSync()\`. The spike confirmed that \`transaction(async)\` rolls back across awaits.

## Q6. Audit outbox

**Design built and tested:**
1. \`migrations/0002_audit_outbox.sql\` adds SQLite \`AFTER\` triggers on organization insert, member insert/role-update/delete, invitation insert/status-update and apikey insert/delete. Each trigger writes an \`audit_outbox\` row. A trigger runs inside the statement that fired it, so the audited row change and its outbox row commit or fail together, with no transaction API involved.
2. \`src/outbox.ts\` drains pending rows grouped by organization into that organization's \`OrgAudit\` Durable Object, then marks them delivered with a single \`batch()\`.
3. \`src/org-audit.ts\` appends in \`transactionSync\`, builds a SHA-256 hash chain (\`prev\` → \`hash\`), and skips any \`outbox_seq\` it already holds. Delivery is at-least-once and appends are idempotent.

**What the tests showed (\`results/flows.json\` \`audit\`):**
- After the flows, the outbox held organization.created, member.added, invitation.created, invitation.accepted, member.added and api_key.created.
- A simulated crash between append and mark (\`drainCrashAfterAppend\`: 20 appended, 0 marked), then a retry (\`drainRetry\`: 0 re-appended, 20 marked), left the chain valid (\`orgChain\`: length 6, valid true).
- **Statement atomicity holds.** A \`BEFORE INSERT\` fault in the outbox path made the member insert fail, and the member row rolled back together with its outbox row (\`memberRows: 0\`).
- **Action atomicity fails.** In that same request the organization insert had already committed (\`organizationRowLeft: true\`, with an \`organization.created\` outbox row). The result is an organization with no owner, and the client got a 500.
- An \`after\` hook that throws (today's model for writing audit events) returns 500 to the client, but the organization and its owner membership are already committed (\`afterHookFailure.rowsLeft.members: 1\`). Hooks run after the adapter writes and have no transaction to roll back.
- The trigger only sees the row. \`actor_id\` was null for every event except invitation.created (where \`inviterId\` is on the row). Organization \`createdBy\` was null in this run. Attributing actors, SCIM credentials or API keys needs another source, for example a per-request context row, and writing that row is itself non-atomic on D1.

**Can we keep "an action and its audit event commit together or not at all" (\`apps/api/src/auth.ts:4-8\`) on D1? No.** The trigger outbox guarantees that every committed row change gets exactly one outbox event and that the chain is complete and tamper-evident. It cannot guarantee that a multi-statement Better Auth action is all-or-nothing, and it does not record who acted. The most it offers is "audited if it happened", with partial actions possible and visible in the log. Getting the current guarantee back requires an adapter with real transactions: Postgres through Hyperdrive, or a Durable-Object-SQLite adapter as in Q3 option 2.

## Unverified or not covered

- Remote D1 latency, read replicas and the Sessions API were not measured; everything ran locally.
- SAML, a real OIDC login round trip, Google sign-in, and SCIM on any transactional backend were not tested.
- Better Auth's own rate limiter on D1 or secondary storage was not tested. \`deferUpdates\` for API keys was not tested.
- The "uses \`batch()\` for atomicity" claim in the 1.5 release post may apply to code paths the spike did not reach. Grepping \`.batch(\` in \`better-auth\` and \`@better-auth/kysely-adapter\` 1.7.29 finds only introspection calls.
