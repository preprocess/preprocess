# @alchemy.run/domain maturity (read 2026-12-04)

Scope: npm package `@alchemy.run/domain`, source `alchemy-run/alchemy` → `packages/domain`. Repo cloned 2026-12-04 with all tags; `origin/main` = `0a13b98f46fa` (2026-12-04T04:32Z). "R" below means a repo file at that commit unless a tag is named. GitHub API reads are unauthenticated, 2026-12-04 ~04:40–05:10Z. PR numbers below come from squash-commit subjects (`(#NNNN)`).

## Releases

| Version | npm publish (UTC) | git tag → commit (commit time) | GitHub release published |
|---|---|---|---|
| 2.0.0-beta.84 | 2026-10-24 04:00:40 | v2.0.0-beta.84 → c78e72bc1 (2026-10-24 00:39) | 2026-10-24 04:01:53 |
| 2.0.0-beta.85 | 2026-11-02 21:05:33 | v2.0.0-beta.85 → d0b4a3326 (2026-11-02 21:00) | 2026-11-02 21:06:19 |
| 2.0.0-beta.86 | 2026-11-12 09:38:58 | v2.0.0-beta.86 → dc25b0963 (2026-11-12 09:29) | 2026-11-12 09:34:05 |
| 2.0.0-beta.87 | 2026-11-12 22:27:38 | v2.0.0-beta.87 → 33c10dd55 (2026-11-12 22:18) | 2026-11-12 22:23:24 |
| 2.0.0-beta.88 (latest) | 2026-12-03 01:49:23 | v2.0.0-beta.88 → 2de9f7785 (2026-12-03 01:40) | 2026-12-03 02:41:20 |

- The parent's npm figures are confirmed. `npm view @alchemy.run/domain time --json` also lists placeholder versions `0.0.0-stage` and `0.0.0`, both published 2026-10-21 (package created 2026-10-21T16:57:42Z). dist-tags: only `latest = 2.0.0-beta.88`. npm maintainers: pear-alchemy, blankparticle, sam-goodwin. (npm CLI, read 2026-12-04)
- Each tag is an annotated tag on a `chore(release): 2.0.0-beta.N` commit by alchemy-version-bot; Domain is versioned in lockstep with `alchemy`. Its peer dependencies pin the exact alchemy version, for example `"alchemy":"2.0.0-beta.88"`, and from beta.86 also `@alchemy.run/cloudflare`, `rivet` and `effect-cluster` at the same exact beta. (`npm view @alchemy.run/domain@2.0.0-beta.N peerDependencies`, read 2026-12-04)
- GitHub releases carry `prerelease=false` even though they are betas. (https://api.github.com/repos/alchemy-run/alchemy/releases, read 2026-12-04)
- Cadence: the gaps are 9.7 d, 9.5 d, 0.5 d and 20.1 d, so 4 releases in 40 days (mean 10 days, irregular). beta.86 and beta.87 shipped the same day. The repo-wide cadence before that was similar: beta.81 on 10-05, beta.82 and beta.83 on 10-12 (GitHub releases API, same read).
- The package moved out of `alchemy` into its own package in #2348 (`2f226d998`, 2026-10-19), first released as beta.84 (`git log --diff-filter=A -- packages/domain/package.json`; R `CHANGELOG.md` L851).

## Breaking changes per release

Volume per release. Counts are `git rev-list --count` over the tag range and include the release commit. "CF" means `packages/cloudflare` + `packages/cloudflare-runtime`.

| Range | All commits | Commits touching packages/domain | Commits touching CF | packages/domain diff |
|---|---|---|---|---|
| beta.83→84 | 156 | 4 | 51 | 37 files, +10,181 (package created) |
| beta.84→85 | 257 | 45 | 87 | 41 files, +10,064 / −1,437 |
| beta.85→86 | 168 | 18 | 60 | 48 files, +8,729 / −1,545 |
| beta.86→87 | 16 | 3 | 7 | 8 files, +341 / −31 |
| beta.87→88 | 279 | 83 | 62 | 275 files, +84,770 / −4,446 |
| beta.88→main | 51 | 7 | 11 | 16 files, +510 / −520 |

Sources: `git log/diff --shortstat <prev>..<tag> -- packages/domain`; the changelog is R `CHANGELOG.md` (beta.88 L1–329, beta.87 L330–363, beta.86 L364–568, beta.85 L569–838, beta.84 L839–1032); the blog posts are R `website/src/content/docs/blog/*` (also served at https://alchemy.run/blog/…).

### beta.84 (2026-10-24): first release of the package
- BREAKING: Domain moved out of `alchemy` into `@alchemy.run/domain` (#2348) and stopped importing Cloudflare (#2315). R `CHANGELOG.md` L849, L851.
- At this tag the Cloudflare host lived in `@alchemy.run/cloudflare/Domain` (`v2.0.0-beta.84:packages/cloudflare/src/Domain/index.ts`; `v2.0.0-beta.84:packages/domain/src/index.ts` L18).
- Domain commits: #2348, #2436 (docs) and #2422 (tsrs typecheck).

### beta.85 (2026-11-02): 45 Domain commits
Breaking for Domain API users. The list comes from R `CHANGELOG.md` L571–588 and R `blog/2026-11-01-beta-85.mdx` L56–60, L202–268.
- **API**: a command client takes `(target, input, options)` (#2561). `Domain.Api` takes `{ model }` and `api.entries` becomes `api.serves` (#2820). `testClient` becomes `clientInProcess` (#2550). A command's `target` must be its aggregate's id schema (#2563). An adapter that returns a value its schema rejects now dies (#2548). `Test.make` moved to `@alchemy.run/test` (#2621).
- **Stories**: `externalSystems`→`stub`, `expectCall`→`call`, `resolve`→`succeed`. Every call needs a `call` step, and unasserted events fail the story (#2551, #2477, #2481).
- **Wire / live reads**: `watch` streams `{ state, cursor }`, and `events` ends with `CaughtUp` (#2579). `correlationId` is kept on the wire (#2565). Filters and live reads are decoded with schemas (#2639).
- **Storage / DO layout (migration)**: the deployed layout is versioned. On the first deploy, each Worker hosting a model gets the tag `alchemy:domain:v0`, and every DO class is renamed `<Model>.<Name>` with Cloudflare `renamed_classes` (#2560). Two models sharing an aggregate fail with `AmbiguousDomainLegacyData` until one sets `legacyData: true`. A newer layout refused downgrade with `DomainVersionTooNew` (`v2.0.0-beta.85:packages/cloudflare/src/Domain/Version.ts` L62, L88). `layerDurableObjects()` and `layerDurableObjectEngine()` became factories, with an optional `jurisdiction`; changing the jurisdiction starts the model empty (#2601). Bumping a view's version rebuilds it (#2875).
- Non-breaking additions: toHttpApi/OpenAPI (#2587), the MCP/AI adapter (#2586), the CLI (#2588), Foldkit (#2700), `Aggregate.predict`/`View.evolve` (#2568), and Schema-keyed views (#2554).

### beta.86 (2026-11-12 09:38): 18 Domain commits
Breaking list: R `CHANGELOG.md` L366–400 and R `blog/2026-11-12-beta-87.md` L30–89. The beta.87 post covers both releases; no separate beta.86 post exists in `blog/`.
- **Declarations are pure; handlers and read checks move to Layers; clients can no longer read aggregates** (#3078). `validate` moves to `toLayer`. In-model reads are renamed: `accounts.state(ref)`→`accounts.get(ref)` and `summaries.query(ref)`→`summaries.get(ref)`. Clients read views instead (`bank.AccountSummary.get(id)`). Blog L32–45.
- **Import path moved**: `@alchemy.run/cloudflare/Domain` → `@alchemy.run/domain/Cloudflare`, and a Stack hosting a model must register `DomainCloudflare.providers()`, which runs the deploy-time backfill (#3161). Blog L45–50. `./Cloudflare` was not in beta.84's exports.
- `toHttpApi`/`toMcp`/`toToolkit`/`toCli` expose nothing unless listed in `expose` (#2950), blog L70. Queries are exposed on HTTP, CLI and MCP, and each command returns a receipt (#3012).
- **CF storage**: Domain classes are migrated with `renamedFrom` (#3165, an `@alchemy.run/cloudflare` breaking change). This commit removed the `DomainVersionTooNew` symbol (`git log -S DomainVersionTooNew`). Whether a beta.88 Worker refuses a downgrade is **unverified**.
- New: `Domain.Query` (#2803), Rivet and Effect Cluster hosts (#3143), and `locationHint` (#3248). Bounded list reads (#3275) are a fix.

### beta.87 (2026-11-12 22:27): 3 Domain commits
- #3294: live reads are pushed over WebSockets on every platform. This is a transport change, not listed as breaking (R `CHANGELOG.md` L330–363). #3291: an empty command/query input is typed as a JSON object.
- **Release-notes mismatch**: R `blog/2026-11-12-beta-87.md` L59 and L461–507 say the first deploy moves every model into one DO class (`Bank.Domain`). That change is #3049, merged 2026-11-26 after the beta.87 tag, and first shipped in beta.88 (`git log v2.0.0-beta.87..v2.0.0-beta.88` contains `f244e1b7f`). Issues #3391 and #3392 report this mismatch (titles read via search API; bodies **unverified**).

### beta.88 (2026-12-03): 83 Domain commits, ~85k lines added (much of it the Verify/Prove/Explore prover)
Breaking for Domain users. Sources: R `CHANGELOG.md` L3–45 (domain L29–35) and R `blog/2026-12-01-beta-88.md` L26–113.
- **A command has no `target`**. The input names the instance, and the aggregate gives `keyOf`, so every call site drops the id argument (#3420 Decision). Blog L39.
- **`middleware` lists run in written order**, so every list with 2+ entries must be reversed (#3413, #3454). Blog L60.
- **`Domain.verify` is removed**. Building the model's Layer dies with every definition problem (#3569). Blog L69.
- **Every command client error type includes `ConsistencyTimeout`**, so a command with no rejections is no longer typed `never` (#3469). Blog L81.
- **`CommandIdReused`**: a resend of the same `commandId` with a different input now fails (#3810). The Foldkit `Failure` gains `Reused`. Blog L82. This does not yet hold for Decisions (open #3987).
- **Read access is checked after waiting for your write** (#3814).
- `DomainRivet.layerDurableObjects` and `DomainCluster.layerEntities` lose `name`/`main`/`pool`/`handler` (#3835). Blog L83.
- **Peers**: published beta.88 requires `effect ~4.2.0` and `@effect/sql-pg ~4.2.0` (#3964, `fix(deps)!`, merged 12-03). The beta.88 blog, dated 12-01, still says `~4.1.7` (L38). A second docs/artifact mismatch.
- **CF storage / DO schema (automatic migration on deploy)**:
  - #3049: each model lives in one DO class, `<Model>.Domain`. The deploy moves every object out of the v0 classes through the `AlchemyDomainMigration` Workflow, then deletes the old classes (R `packages/domain/src/Cloudflare/Version.ts` L3–12, `DOMAIN_VERSION = 1`). Follow-up fixes: the migration Workflow respects jurisdiction (#3891, closing #3871), and a first-deploy backfill hang plus a non-converging Worker (#3977).
  - #3716: per-source cursor rows for projection keys. The new code still reads the legacy `meta.checkpoints` (`git show 33a9f8ab2`).
  - #3712 + #3221: receipts, delivery marks and cancelled names are now pruned (defaults `receipts: "30 days"`, `deliveries: "7 days"`, `cancelled: "7 days"`; `v2.0.0-beta.88:packages/domain/src/DurableObjects.ts` L341, L370, L381; blog L970–982). This bounds per-instance growth, and it also means command-id dedup no longer lasts forever. #3689 keeps a pruned scheduled command `AlreadyExecuted`.
  - #3601: a command scheduled and run on beta.85 does not run again after the upgrade.
- **Wire**: signed receipts (#3894, adds `ReceiptKey`/`SecretReceiptKey`); snapshot and watch say which event they reflect (#3693, additive); a live read ends when its middleware's verdict expires (#3458). Whether old clients interoperate with beta.88 servers is **unverified**; the protocol carries no version I could find.
- Big additions: Decision, Rewrite and Compaction, Sealed/Vault crypto-shredding, event import (#3457), Verify/Prove/Explore, and Effect UI. Effect UI is the only part the docs call "Experimental" (R `website/src/content/docs/domain/effect-ui.mdx` L6–7).

### Public export diff, beta.84 → beta.88
Source: `git diff` of `packages/domain/package.json` `exports`/`publishConfig.exports` and `src/index.ts`. The `./*` subpath exports every top-level `src/*.ts`, so every new file there is a new public subpath.
- **Removed or renamed (breaking)**: `Domain.Api.Entry` (v84 index L162) → `Api.Servable`; `Domain.Api.AggregateClient` (L169) is gone, since aggregates can't be read (#3078); `Domain.Aggregate.Inst` (L86) → `Aggregate.InstanceOf`. `Domain.Read` changed from a type-only to a value export (v84 L194 → v88 L427). `Projection.Input`'s first type parameter widened from an aggregate to `Key.Any`. `ExternalSystem.Op` gained an `Error` parameter.
- **Moved**: the Cloudflare host moved from `@alchemy.run/cloudflare/Domain` to `@alchemy.run/domain/Cloudflare` (v84 L18 → v88 L19).
- **New subpaths**: `./AWS`, `./Cloudflare`, `./EffectCluster`, `./GCP`, `./Rivet`. `./Explore/internal/*`, `./Prove/internal/*`, `./Verify/internal/*`, `./internal` and `./*/internal` are blocked (null).
- **New top-level files, each a subpath**: Ai, Annotations, Backfill, CatchUp, Cli, Compaction, Decision, DefinitionError, DurableObjects, EffectUI, Explore, FanOut, Foldkit, HostKeyStore, Http, Implemented, Key, KeyStore, KeyWrap, MemoryKeyStore, Mention, NoKeyWrap, Prove, Query, ReceiptKey, Relation, Rewrite, RootKeyWrap, SqlKeyStore, Thunk, TwoPhase, Vault, VaultError, VaultLive and Verify. `DurableObjects` and `Kernel`-adjacent internals are reachable as public subpaths through `./*`.
- **New root exports**: CommandIdReused, DefaultConsistency, AlreadyExecuted, AlreadyCancelled, NotScheduled, UnexpectedVersion, ImportOutOfOrder, Decision, Key, Rewrite (+RewriteReceipt, InvariantBroken), Compaction (+CompactionReceipt, CompactionLossy), Query, Relation, Sealed, Vault, KeyStore, KeyWrap, VaultLive, MemoryKeyStore, HostKeyStore, NoKeyWrap, RootKeyWrap, ReceiptKey, SecretReceiptKey, ReceiptKeyError, VaultTest, sealedInTest, VaultError, setExpiry, protocolInProcess and DefinitionError. The beta.88 index defines these at L74–76, L359 and L373–427.
- **Dependencies**: new runtime deps `oxc-parser` and `z3-solver` (for Verify/Prove). New optional peers: `@alchemy.run/{aws,cloudflare,effect-cluster,gcp,rivet}`, `@distilled.cloud/cloudflare`, `@effect/sql-pg` and `foldkit`.

## Coming next (on main after beta.88, unreleased)
`git log v2.0.0-beta.88..origin/main -- packages/domain` (7 of the 51 commits):
- #4049 `fix(domain)`: judge events reads and page lists with any numeric cursor (fixes #4039; negative or NaN cursors hung live reads).
- #4056 `fix(domain)`: deliver a new instance's first event without the directory (fixes #4029, 14–30 s first-delivery latency).
- #4042 `fix(domain)`: moves bind only stored retiring classes and wait out a long saga run (fixes #4028, `DomainMoveFailed` under `alchemy dev`).
- #4057 `refactor(cloudflare/durable-objects)`: tracks moves per instance.
- #3997 `fix(domain)`: an AI.Process can mention two models (fixes #3947).
- #4011 `feat(ai)!`: renames session hosts and harness storages. Breaking for `@alchemy.run/ai` and touches Domain files. Its Domain-user impact is **unverified**.
- #3839 `docs(domain)`: Effect UI becomes the recommended frontend.

None is marked breaking for the Domain API. Two of them change the DO move/migration path again (#4042, #4057).

## Issues

**Counts (GitHub search API, read 2026-12-04):**
- Open issues in the repo: **395**. `open_issues_count` = 719 includes open PRs.
- Domain-related open issues: `is:open domain` = 101 (includes Cloudflare DNS "domain" issues), `domain in:title` = 71, `"@alchemy.run/domain"` = 41, `projection` = 23, `aggregate` = 38, `view` = 47. The union of those keyword searches is 115 issues. My manual title pass over that union puts **about 69 open issues** about the Domain package (~17% of open issues). This count is a manual classification and not exact.
- 64 closed issues have "domain" in the title.
- Labels exist (bug, enhancement, …), but none of the issues read here carries a label.
- GitHub Discussions returns 404 (https://github.com/alchemy-run/alchemy/discussions, read 2026-12-04).

| # | Title (short) | State | Opened | Closed | Author | Maintainer response |
|---|---|---|---|---|---|---|
| [3570](https://github.com/alchemy-run/alchemy/issues/3570) | End a principal's live reads when its session is revoked | open | 11-20 | — | sam-goodwin (maintainer) | self-filed; 0 comments |
| [3682](https://github.com/alchemy-run/alchemy/issues/3682) | Restore an instance's stored log verbatim, across hosts | open | 11-23 | — | creatifcoding | none |
| [3714](https://github.com/alchemy-run/alchemy/issues/3714) | Domain on Cloudflare: Durable Object point-in-time recovery | open | 11-23 | — | qcho | none |
| [3811](https://github.com/alchemy-run/alchemy/issues/3811) | Follow a View's events without its whole state in every entry | open | 11-27 | — | artile (Taras Kornichuk, 2nd-largest Domain committer) | 1 comment, by the author |
| [3870](https://github.com/alchemy-run/alchemy/issues/3870) | DO `schedule` writes arming record and timer outside a transaction | open | 11-29 | — | xofromthemoon | none; code unchanged on main |
| [3871](https://github.com/alchemy-run/alchemy/issues/3871) | `AlchemyDomainMigration` Workflow ignores jurisdiction | closed | 11-29 | 12-01 | xofromthemoon | fixed by #3891 (in beta.88) |
| [3896](https://github.com/alchemy-run/alchemy/issues/3896) | Verify replays external-system class answers as plain objects | open | 12-01 | — | creatifcoding | none |
| [3897](https://github.com/alchemy-run/alchemy/issues/3897) | Story query step hangs on a stubbed external system | open | 12-01 | — | creatifcoding | none |
| [3936](https://github.com/alchemy-run/alchemy/issues/3936) | Prove: NullOr(DateTimeUtc) vs null unsupported | open | 12-01 | — | maximebrmd | none |
| [3937](https://github.com/alchemy-run/alchemy/issues/3937) | Prove: second decision in one report "not declared" | open | 12-01 | — | maximebrmd | none |
| [3938](https://github.com/alchemy-run/alchemy/issues/3938) | Prove: opaque result proves schema but not the same invariant | open | 12-01 | — | maximebrmd | none |
| [3939](https://github.com/alchemy-run/alchemy/issues/3939) | InMemory: live read refused by middleware never answered (1006) | open | 12-01 | — | maximebrmd | none |
| [3940](https://github.com/alchemy-run/alchemy/issues/3940) | Story query step ignores Story.clock | open | 12-01 | — | maximebrmd | none |
| [3947](https://github.com/alchemy-run/alchemy/issues/3947) | ai: process mentioning two Domain models gets one model's Internals | closed | 12-01 | 12-03 | maximebrmd | fixed by #3997 (main, unreleased) |
| [3985](https://github.com/alchemy-run/alchemy/issues/3985) | Story: policy `retry` sleeps on Effect Clock; story hangs | open | 12-02 | — | creatifcoding | none |
| [3986](https://github.com/alchemy-run/alchemy/issues/3986) | Verify: input with pattern check fails `Verify.aggregate` | open | 12-02 | — | creatifcoding | 1 "+1" from a user |
| [3987](https://github.com/alchemy-run/alchemy/issues/3987) | Decision command resent with other input skips `CommandIdReused` | open | 12-02 | — | creatifcoding | none |
| [4003](https://github.com/alchemy-run/alchemy/issues/4003) | Vault: should a shredded subject stay shredded; restored key store | open | 12-03 | — | rmp613 | none |
| [4018](https://github.com/alchemy-run/alchemy/issues/4018) | Query: receipt commits not `AtLeast` under exactOptionalPropertyTypes | open | 12-03 | — | kriegcloud | none |
| [4019](https://github.com/alchemy-run/alchemy/issues/4019) | Verify: model search leaves Prove-proved rules "only checked" | open | 12-03 | — | kriegcloud | none |
| [4028](https://github.com/alchemy-run/alchemy/issues/4028) | `alchemy dev` binds retiring v0 classes; saga fails `DomainMoveFailed` | closed | 12-03 | 12-03 | kriegcloud | fixed by #4042 (main) |
| [4029](https://github.com/alchemy-run/alchemy/issues/4029) | `alchemy dev`: first event to new projection key takes 14–30 s | closed | 12-03 | 12-03 | kriegcloud | fixed by #4056 (main) |
| [4039](https://github.com/alchemy-run/alchemy/issues/4039) | events: negative/NaN cursor skips validate and hangs | closed | 12-03 | 12-04 | servaasvdc | fixed by #4049 (main) |
| [4055](https://github.com/alchemy-run/alchemy/issues/4055) | Effect Cluster host: 159 SQL statements per event (13 patched) | open | 12-03 | — | Yorizel | none |

Table sources: `https://api.github.com/repos/alchemy-run/alchemy/issues/<n>`, `/comments` and `/events`, plus `/issues?state=all&sort=created` pages 1–3, read 2026-12-04. Every closure was `closed by sam-goodwin` (events API). Fix PRs were found by searching PRs for each issue number. Dates are 2026; author handles are as shown on GitHub.

Response pattern. The 5 named issues (opened 11-20 to 11-29) have no maintainer comment and no fix after 5–14 days. Every Domain issue newer than #3870 that did get handled was fixed by a sam-goodwin PR within 0–2 days, with no discussion on the issue. Several issues say they were written with an AI model ("Clanked by Opus 5.5" in #3811 and its comment).

**#3811: View events carry the whole state.** Each `events` entry carries `{ event, state, envelope }`. In a 2,000-row View, one row change produced a 295 KB entry where the event alone was 0.4 KB; `watch` frames were 294.7 KB. The author's comment shows the state is also stored once per entry. On Durable Objects that is an `entry:<seq>` row next to the snapshot, so a key grown to N rows through N events holds about N²/2 rows of state. In their spike a single entry reached 1.1 MB and folding 50 changes blocked the event loop for 2.5 s. They ask for a `state: false` option and for storage that does not keep the state per entry, or a retention floor. No maintainer response. On main, `ViewEntry` still has `state: Json` (R `packages/domain/src/Platform.ts` L1135–1142), and the view `entry:` rows are still written (R `DurableObjects.ts` L2475, L2586–2592). This matters most for DO hosting: storage per view key grows quadratically for list-shaped views, a 128 KB-plus value per entry pushes against DO per-value and storage limits, and every live read ships the full state. A list view must be designed around this, or the library must be patched.

**#3570: revoked sessions keep live reads open.** Filed by the lead maintainer as a follow-up to #3458. A live read ends only when its middleware's verdict expires (`setExpiry`/validUntil). A sign-out or admin revocation does not end it. The hard part is fan-out: a principal's sockets sit in every DO that owns a watched key, so ending them needs a principal→subscription index or a broadcast. No design or comments yet. For security, this means a revoked user keeps receiving pushed view updates until the verdict's TTL ends, so short verdict TTLs are the only mitigation today.

**#3682: restore a stored log verbatim.** `client.import` (#3457) re-commits events as new. Every event gets the import's `commandId`/`correlationId`, `trace` is dropped, `seq` is renumbered, and dedup is by commandId rather than content. The issue proposes `AggregateStore.restore(id, rows, { expectedVersion })`: atomic, content-idempotent, with seq-gap checks. The author carries a local patch on beta.87 for InMemory, DO and Rivet. No maintainer response. For hosting, this means there is no supported way to move an instance between hosts or DO namespaces, or to restore from backup, while keeping audit and correlation chains. Backfill and migration tooling has to be built outside the library.

**#3714: Durable Object point-in-time recovery.** The Cloudflare host never exposes `ctx.storage`, so DO PITR (`getBookmarkForTime`/`onNextSessionRestoreBookmark`) is unusable. The author patched it in and ran it on beta.87. A restore rolled back the aggregate's meta, events and outbox (version 5→3). Consumers kept their cursors at 5, so the re-issued seqs 4 and 5 were **silently dropped** as duplicates by every view and projection. The issue proposes an operator restore API that raises the seq floor, or suggests using Rewrite (#3652) for undo. No maintainer response. In practice there is no safe disaster-recovery path for one aggregate on DO today. A raw PITR desynchronises every read model with no error, so recovery means a full projection rebuild, and policies cannot be rebuilt at all.

**#3870: `schedule` is not transactional.** On DO, `schedule` does `put(armed:)`, `put(scheduled:)`, `listAfterCommit` and `timers.schedule` with no `state.storage.transaction`, while `unschedule` beside it uses one. If the object stops after `armed:` is durable but before the timer is, a redelivered policy hits the early return, and the deadline never fires and nothing reports it. The author found this by reading the code and did not reproduce it. No response. On main the code is unchanged: the writes are at R `packages/domain/src/DurableObjects.ts` L2233–2241, inside `exclusively` but outside a transaction. Whether Cloudflare's write coalescing makes these writes atomic is **unverified**. Deadlines and sagas that rely on scheduled commands could stall silently.

**Newer Domain issues (after #3870):**
- **#3871** (jurisdiction ignored by the migration Workflow). The Workflow's instances carry object ids, so EU-jurisdiction data would pass through a non-jurisdiction Workflow. Fixed in beta.88 by #3891; it matters for data residency.
- **#3896, #3897, #3936–#3938, #3940, #3985, #3986, #4019** are bugs in the test and proof tooling (Story, Verify, Prove): hangs, false "not proved", and clock handling. They lower confidence in the beta.88 Verify feature but do not touch production hosting.
- **#3939**: on InMemory, a live read refused by middleware gets close code 1006 instead of a typed refusal. No data leaks, but it is a bad error path for auth.
- **#3947**: an AI process can't mention two models (fixed by #3997).
- **#3987**: a Decision's command skips the new `CommandIdReused` check, so a resend with a different input silently returns the first receipt. This is an idempotency correctness gap on DO.
- **#4003**: Vault design question. A shredded subject gets a new key on the next seal, and restoring a key-store backup can bring back shredded keys. Relevant to GDPR erasure with backups.
- **#4018**: a type mismatch under `exactOptionalPropertyTypes`.
- **#4028**: under `alchemy dev` every object moved out of an empty v0 class, and long sagas failed `DomainMoveFailed`. Fixed by #4042, unreleased.
- **#4029**: under `alchemy dev`, commit-to-handler for a new projection key took 13.7–30.2 s cold and 2.8 s warm. One import of 155 items left 609 objects (155 projection-key objects, 155 aggregate objects and 286 directory nodes). Fixed by #4056, unreleased. It shows the per-key object fan-out cost.
- **#4039**: a negative or NaN `after` cursor skips `validate` and hangs on empty keys. Fixed by #4049, unreleased. A missing input check on the live-read wire.
- **#4055**: on the Effect Cluster host, stock beta.88 is correct but costs 159.3 SQL statements per event (13.1 patched), 4,489 B stored versus 1,583 B, a 60 s stale-lease stall after a crash, 50 s resume after a mid-drain deploy, and one 10.1 MB catch-up frame for 5,003 events. The reporter carries about 4,600 lines of patches, and 31 of 39 hunks failed to apply when porting from beta.87 to beta.88. This is not the Cloudflare host, but the drain, lease and inbox logic lives in the shared `DurableObjects.ts`, and it shows how expensive a downstream fork is to keep.

## Maintainers
- **Commits touching `packages/domain` on main since 2026-10-05 (60 days): 160.** By author: sam (sam@alchemy.run, i.e. Sam Goodwin / sam-goodwin) 96; Taras Kornichuk 35; digicoder 6; Rahul Mishra 6; alchemy-version-bot 5; Dallen Pyrah 4; wikirik-agent, Stvya, Riordan, Qcho, Manoel Neto, Maguire Krist, Jeremie Dayan and 0xMilkEnjoyer 1 each. "Sam Goodwin" is also a co-author on 47 commits by others. (`git log origin/main --since=2026-10-05 --format=%an -- packages/domain`)
- **Lines added to packages/domain in that window**: sam 110,899 of about 121.5k (**~91%**), then Taras Kornichuk 8,950. (`git log --numstat`, summed by author)
- **Bus factor ≈ 1.** Sam Goodwin wrote most of the code, is co-author on most other merges, is the `package.json` author, and closed every Domain issue checked here. Taras Kornichuk is the only other sustained contributor. The package is ~85.6k lines of `src` (`git ls-files packages/domain/src | xargs cat | wc -l`).
- **Stated maturity**: the README and https://alchemy.run/domain/ (read 2026-12-04, first ~3k chars) do not call Domain beta, experimental or stable. The only status label in the Domain docs is "Experimental" on `EffectUI` (R `website/src/content/docs/domain/effect-ui.mdx` L6–7). The only maturity signal is the `2.0.0-beta.N` version and the beta.88 note that "Effect can break unstable APIs" in a minor (R `blog/2026-12-01-beta-88.md` L38).
- **Stable 2.0 plan**: I found none. A repo-wide grep of `*.md`/`*.mdx` for "stable release", "2.0 stable", "general availability", "release candidate", "out of beta" and "roadmap" turned up nothing about Alchemy 2.0 leaving beta. A web search for an "alchemy 2.0 stable release" roadmap (2026-12-04) found only beta release posts. Discussions are not enabled (404). Whether a plan exists elsewhere (X/Discord) is **unverified**.

## What this means for maintenance cost
In 40 days, every release changed the Domain API, the Cloudflare DO layout or the peer set. The changes were: two automatic DO class migrations (renames in beta.85, an object move into one class per model in beta.88), a moved import path, aggregate reads removed, middleware order reversed, `target` removed, and an Effect minor pinned with `~`. Staying current therefore means an upgrade of roughly a day or more every ~10 days, and each upgrade must be tested against a deployed DO namespace because the deploy itself migrates storage. The open issues that matter for an event-sourced DO backend (quadratic view-entry storage #3811, no safe DO restore #3714/#3682, non-transactional `schedule` #3870, session revocation #3570) have no maintainer response. With a bus factor of about one, any fix we need would likely be ours to write or carry as a patch, and #4055 shows a patch set losing 31 of 39 hunks in one release.

## Sources
- npm CLI: `npm view @alchemy.run/domain time|dist-tags|maintainers|repository --json` and `npm view @alchemy.run/domain@2.0.0-beta.{84..88} peerDependencies`, read 2026-12-04.
- Git: https://github.com/alchemy-run/alchemy, full clone with tags, `origin/main` 0a13b98f46fa (2026-12-04T04:32Z). Tags v2.0.0-beta.84…88 → c78e72bc1, d0b4a3326, dc25b0963, 33c10dd55, 2de9f7785. Files: `CHANGELOG.md`, `packages/domain/{package.json,src/index.ts,src/Platform.ts,src/DurableObjects.ts,src/Cloudflare/Version.ts,src/ReadRpcs.ts}`, `website/src/content/docs/blog/{2026-10-22-beta-84.md,2026-11-01-beta-85.mdx,2026-11-12-beta-87.md,2026-12-01-beta-88.md}`, `website/src/content/docs/domain/*.mdx`.
- GitHub API (unauthenticated), read 2026-12-04: `/repos/alchemy-run/alchemy`, `/releases`, `/labels`, `/issues/{3570,3682,3714,3811,3870}` with `/comments`, `/issues?state=all` pages 1–3, `/issues/{3871,3947,4028,4029,4039}/events`, `/search/issues` (counts and fix-PR lookups). Raw JSON is saved in `~/.capy/work/maturity/gh/`.
- Web, read 2026-12-04: https://alchemy.run/domain/, https://github.com/alchemy-run/alchemy/discussions (404), and a web search for the Alchemy 2.0 stable roadmap.
