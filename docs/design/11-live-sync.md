# 11. Live sync

Synced surfaces read their rows from one live connection per browser tab and
organization, and compute every view, filter, group and count in the tab. Cases
was the first such surface; agents (the agents list, an agent page's header) and
each person's Inbox with the sidebar's unread count followed (Entities), then
Home's counts and previews (Home). There is no second read path: when the pipe
is down the surface shows its last rows and says it is reconnecting.

## Shape

```mermaid
sequenceDiagram
  participant B as Browser (TanStack DB)
  participant W as API Worker
  participant P as Postgres
  participant D as OrgSync DO (per org)
  B->>W: write (POST/PATCH …)
  W->>P: transaction
  P-->>P: deferred trigger stamps sync_changes version
  W->>D: poke (hint only)
  D->>P: pull changes after cursor (through access.ts)
  D-->>B: changes {from, to, upserts, deletes}
```

- **Postgres is the source of truth** and the API Worker the only writer.
  Deferred constraint triggers (`sync_record_case` on `cases` and
  `case_assignees`; `sync_record_agent` and `sync_record_inbox`, migration
  0060) stamp a gap-free per-organization version into `sync_changes` at
  commit, using the `sync_heads` row of the organization.
  `sync_record_access` on `member`, `groups`, `group_members` and
  `agent_grants` bumps `sync_heads.access_version`.
- **The poke is a hint.** After commit the API calls `pokeSync`
  (`apps/api/src/sync/publish.ts`), which never throws. A lost poke costs
  latency, never data: the DO pulls by version, and its 30 s alarm pulls while
  any tab is connected.
- **The DO is a rebuildable projection** (`apps/api/src/sync/org-sync.ts`).
  Its SQLite holds rows, their versions and the open connections. It serves
  exactly one organization. Dropping it loses nothing: it backfills from
  Postgres under a new epoch and every client resets.
- **Visibility follows access.ts.** Owners and Admins see every case; others see
  the agents their groups' grants reach. Each connection carries an access
  token (SHA-256 of what it may see). When access changes the DO sends deletes
  for rows a connection may no longer see, or closes it with 4403 when the
  visibility cannot be recomputed. It fails closed.
- **Rows carry no secrets** (`apps/api/src/sync/projection.ts`): ids for people
  and groups, which the browser resolves from the directory it reads from the
  API.

## Protocol

`packages/sync/src/protocol.ts` is the contract. JSON text frames.

| Frame | Direction | Meaning |
| --- | --- | --- |
| `hello {epoch, cursor, access, entities?, missing?}` | client → server | Start or restart after a gap. `entities`: what the client keeps; omitted, `case` only. `missing`: of those, the ones it holds none of because its page's seed carried only some (Seeding); omitted, none. |
| `reset {epoch}` | server → client | Drop every row; a snapshot follows. |
| `rows {rows, deletes?}` | server → client | Snapshot or catch-up chunk (500 rows). |
| `ready {epoch, cursor, access, entities?, unread?}` | server → client | Snapshot or catch-up complete. `entities`: on a seed, the entities it carried; omitted, all the hello named. `unread`: on a seed, the person's unread inbox count while their stored inbox is current; omitted otherwise. |
| `changes {from, to, upserts, deletes, access?}` | server → client | Live changes in (from, to]. |
| `changed {kinds}` | server → client | Data not synced row by row changed; refetch it (Change notices). |
| `directory` | server → client | Older servers' `changed {kinds: ["directory"]}`; clients accept it for one release. |

Close codes: 4401 unauthorized (session ended), 4403 access unknown, 4409
rebuilding. A refused upgrade (an ended session answers it 401) reaches the
browser only as close 1006 before `open`; the app then asks
`/api/auth/get-session` whenever its backoff delay goes up, and stops as on
4401 when there is no session. A client that sees `from` differ from its cursor sends `hello`
again. The alarm also sends an empty heartbeat `changes` so an idle client
notices a gap.

## Seeding

A page that shows synced rows renders them on the server. Its loader fetches
`GET /v1/orgs/:org/sync/seed`, which the org's DO answers from the same code
path as a socket's first hello: under the same lock it returns `reset`, the
`rows` chunks and `ready {epoch, cursor, access}` at its current version,
filtered by the same visibility. The page hands those frames to
`SyncClient.seed`, which applies them exactly like socket frames, and the
socket then opens with a hello from that epoch and cursor, so it gets only a
catch-up. There is no second read path: the seed is a sync snapshot, not a
Postgres query.

The seed is skipped when the tab already holds current rows, and is null for
non-members or above 1,000 visible cases when the page needs cases; then the
socket's own snapshot fills the page as before. Members get a seed only of what
they may see. `?entities=case,agent,inbox` names what the tab keeps (default
`case`) and `?need=` what the page shows (default `case`). **A seed carries
only `need`** (`/cases` cases, `/agents` agents, `/inbox` the inbox), so a
page pays for nothing it doesn't show; its `ready` names the entities it
carried, and its access token covers only those. The socket's hello then
says `missing`: the entities the tab keeps but holds none of. The server
checks the token against the entities held, continues those from the seed's
cursor, and sends the missing ones whole in the same catch-up, before
`ready` with the token of everything kept. Until then a surface of a missing
entity isn't ready (`SyncConnection.holds`). A hello without `missing`
(tabs from before it) is answered as before: after a scoped seed its token
doesn't match, so it gets a full snapshot. The app always keeps all three.

**A page's other reads come with its seed.** Every API call a document
makes at once risks one more API isolate starting cold, so a synced page asks
for its other reads on the seed call: `?with=access,directory` adds
`access` (`{ canAssign, startAgents }`, the case access the app used to work
out from `/members`, `/groups`, `/groups/{id}` and `/agents`) and
`directory` (the groups and members of `/groups` and `/members`, with the
fields cases show); `rights` (`{ canAssign, operates }`, the same access
before it meets the agents, `operates` being `"all"` or slugs) is for pages
that hold the agents as synced rows. The API Worker reads them from Postgres beside the DO's
call, under the same access rules, and the frames stay the DO's own. A tab
that holds its rows sends an empty `need=` and gets the extras alone, and
`agent=<slug>` adds that agent as `GET /agents/{agent}` gives it, with its
production deployment (null where that answers 404). The case list
(`/cases`, an agent's Cases), `/agents` and `/inbox` each make this one call
(`page-extras.ts`). A
sync object that can't answer gives null frames, as a seed too large to
carry does, so the page still gets its extras.

## Entities

`SyncEntities` in `packages/sync/src/protocol.ts`; rows are keyed by `id`
within their entity.

| Entity | Row | Who gets it | Versioned by |
| --- | --- | --- | --- |
| `case` | `SyncCase`: a case as the case list shows it | Connections that see the agent (access.ts) | `sync_record_case` on `cases`, `case_assignees` |
| `agent` | `SyncAgent`: slug, production branch, archived, the production deployment (status, model, reasoning, branch, commit, source) | Connections that see the agent, the same rule as its cases | `sync_record_agent` on `agents` and production `deployments` |
| `inbox` | `SyncInboxItem`: one item of a person's inbox, keyed by its item key | Only the person it belongs to, and only when they see the item's agent | `sync_record_inbox` (below) |

**Inbox items are derived.** `apps/api/src/inbox.ts` works out a person's inbox
(the same function `GET /inbox` answers with): cases waiting on their groups,
mentions of their groups, cases assigned to them, approvals and memory rules
they may decide, fields to review, and, for Owners and Admins, guardrail
requests. Every kind is synced as rows; none is left to a change notice.
`sync_record_inbox` stamps a version, with no row, whenever something an item
depends on changes: `case_mentions`, `case_approvals`, `agent_memories`,
`guardrail_requests`, `case_assignees`, a case's status, waited-on group or
review fields, and `inbox_reads` (`read:<userId>`, that person only). The
sync object then works out again, from Postgres, the inboxes of the people
connected, stores what changed at the current version, and sends each person
only their own items. A case title or agent slug change it notices itself. A
person's stored inbox stays current until a pulled stamp may have changed it
(`read:<userId>` theirs; any other, or a change of access, everyone's):
the pull marks it stale in the transaction that moves the cursor past the
stamp. A hello or seed works out only a stale inbox, so a person nobody was
connected as gets theirs worked out then, and the catch-up carries what
changed while they were away; a current one costs no Postgres query. A change of roles,
groups or grants works out every connected inbox again and sends each
connection all of its items; clients that keep inbox items also carry the
organization's access version in their access token, so one that was away
then resyncs instead of resuming.

**Visibility fails closed.** Inbox rows are stored per person and only ever
read for the connection's own user id; an item is sent only if its agent is
one the connection may see (an organization-wide guardrail request only to
Owners and Admins, who see every agent). This is narrower than `GET /inbox`,
which also lists waiting cases and mentions of agents the person can't open.
Agent rows follow access.ts like cases, so a Member's agents list shows only
the agents their groups have grants on. Rows carry ids for groups and people,
the item's case title and agent slug, a mention's or memory's text, and an
approval's payload: never emails, names of people, secrets or tokens.

**Marking read is optimistic** (`apps/app/src/features/inbox/inbox-reads.ts`):
the items show read at once, `POST /inbox/read` records it, and the synced
rows confirm it; a refused write shows them unread again.

**The sidebar's unread count** reads the same rows: the tab's synced inbox once
it is in, before that the inbox rows of the snapshot the page was rendered with
when it carried them (only `/inbox`'s does), else the seed's `ready.unread`,
and otherwise no count. No loader reads it. Every seed names `unread` when the
person's stored inbox is current: their own unread items, of agents they may
see, counted in the sync object with no Postgres query. When it is stale the
seed leaves the count out rather than working the inbox out, so no page pays
for the inbox; the socket's hello works it out and the badge follows. Clients
that don't know the field ignore it.

The app Worker passes `/v1/*` and `/api/auth/*` to the API Worker before
TanStack Start, so the socket upgrade and API calls pay for no router work.

## Home

Home (`/`) is a synced surface: its counts, previews and waiting items are
worked out in the tab from the person's synced cases, agents and inbox, and
only what isn't synced row by row comes from the API, in one query that
change notices refresh. A visit with both already in the tab reads nothing,
so it shows no spinner or skeleton; an update changes rows in place.

| Field (`HomeData`) | Comes from |
| --- | --- |
| `today` running, waiting, done, failed | Synced cases (done and failed: updated in the last 24 hours) |
| `today.deploys` | The API (`deploys`), `deployments` notices |
| `cases` (newest five production cases) | Synced cases |
| `activity` (started, done, failed per hour) | Synced cases; Owners, Admins and Developers |
| `agents`: which four, each one's newest deployment status | The API, `deployments` and `agents` notices |
| `agents`: `live`, `hours` | Synced agents (a production deployment) and cases |
| `review-failed-cases`, `deploy-first-agent` cards | Synced cases and agents |
| Every other card, `dismissed` | The API; the notices below, and the person's own writes |
| `roles` | The API, `directory` notices |
| `deployed` | The API (any agent of the organization, not only those the person sees) |
| `members` | The API, `settings:members`, `settings:groups`, `settings:billing` |
| Waiting items | Synced inbox, oldest first; group names from the API (`groups`), `settings:groups` and `directory` notices |
| Billing tiles and cards | `/billing` queries, `settings:billing` (Owners) |
| `setup` (first-run setup) | The API: `deployments`, `agents`, `settings:members` (invitations), `settings:groups` and `settings:sso` notices |
| `setup.firstCase` | Synced cases: the first agent's first production case |

The API's part is `GET /v1/orgs/{org}/home?omit=synced`: the public
response, with `cases`, `today` and `activity` null, agents' `hours` empty,
and the two cards left out, so the API runs none of the case queries the rows
replace; `setup.firstCase` is null there too. It adds `groups` (id, slug and
name), which name the groups inbox items wait on, so Home reads no case
directory. `deploys` is today's deploy count on its own. Without `omit` the
endpoint answers as before.

`setup.cli` (the person signed in with `preprocess login`) has no notice:
it shows on the next refresh of the API's part, at the latest the deploy
that follows. Billing usage and the credit balance change as cases run, with
no notice either, so Home refreshes them in the background once they are
30 s old; the tiles keep their last values meanwhile.

A document load of Home asks the API for four things at once, after the
session: the root loader's organization list and `/billing/required`, and
Home's `home?omit=synced` and seed, the slowest. Fewer calls at once also
means fewer API isolates started cold for one page.

**Client API** (`apps/app/src/features/home`), for pages that build on
Home. `HomePage` still takes `{ load: HomeLoad, firstName }`, and `HomeData`
and `HomeLoad` keep their shapes (`home-api.ts` exports them).

- `homeFromRows(base, cases, agents, now)` (`home-rows.ts`): `HomeData`
  from the API's part and the rows; pure, no imports past the sync protocol
  and `home-types.ts`. Only live Home imports it, so it loads with Home's
  page code rather than with every first load.
- `useLiveHome(page)` (`live-home.ts`): `HomeLoad` from the loader's
  `{ base, seed, directory, now }`, kept current by the rows, the
  notices and a one-minute clock. Each entity comes from the tab once it
  holds it (`holds`), else from the page's seed; null until every one is
  in.
- `homeBaseQuery(organizationId)` (`home-api.ts`): the API's part, with
  `staleTime: Infinity` and its notice kinds. Add a kind there when Home
  shows something new from the API.
- The route's loader (`routes/index.tsx`) reads the query cache in the
  browser, and asks for a seed with `need=case,agent,inbox`
  (`HOME_SYNCED`) unless the tab holds all three. Each renders on first
  paint: cases the counts, previews and chart; agents the first-agent card
  and whether an Operator or Viewer sees counts at all; inbox the waiting
  count and items. Seeded scenarios hand `HomePage` a `HomeLoad` directly.

Some cards change without a notice the person hears: an MCP connection
needing reauthorization, and MCP servers for Developers (`settings:integrations`
is for Owners and Admins), cases started outside the app (`run-test-case`) and
an Operator's first case (`open-first-case`). The person's own writes in the
app refresh every query, and so does a reconnect; otherwise they update on the
next document load.

## Invariants

1. Versions are gap-free per organization; a client never skips one silently.
2. A connection never holds a row its person may not see after the access
   change is processed.
3. One organization's DO never serves another organization (a wrong
   organization gets 403).
4. An update never resets the person's scroll, selection, view or filters:
   rows are keyed by id and views are computed locally.

## Change notices

Surfaces whose data isn't synced row by row (an agent's settings and other
sections, deployments, evals, memories, training, settings) still read the API,
and refetch the moment it changes. After a successful write the API pokes the org's DO with the kinds
the write changed; the DO pulls as usual, then sends each ready connection a
`changed {kinds}` frame holding only the kinds it may hear. A notice is a
hint: Postgres stays the source of truth, the page refetches through the API
and its access rules, and a lost notice only delays a refresh. After a
reconnect the client treats every kind as changed once, since notices sent
while it was away are gone.

**Kinds** (`ChangeKind` in `packages/sync/src/protocol.ts`) are coarse and
carry no row data, names, emails, secrets, keys or tokens: an agent id at most.

| Kind | Changed | Who hears it |
| --- | --- | --- |
| `directory` | People, groups, roles or grants | Everyone in the org |
| `agents:<agentId>` | The agent: settings, network, grants, GitHub link, schedules, secrets, archive, a deploy | Connections that see the agent's cases (access.ts) |
| `deployments:<agentId>` | Deployments, promotions, push builds, guardrail requests | Same |
| `evaluations:<agentId>` | Suites, suite cases, runs, a settled eval case | Same |
| `memories:<agentId>` | A proposed, accepted, dismissed or deleted memory | Same |
| `training:<agentId>` | Datasets, retraining, corrections that feed capture | Same |
| `settings:<area>` for `organization`, `members`, `groups`, `defaults`, `guardrails`, `network`, `sandboxes`, `models` | That settings page | Owners, Admins and Members |
| `settings:<area>` for `secrets`, `api-keys`, `webhooks`, `integrations`, `github`, `opentelemetry`, `audit-logs`, `sso`, `directory-sync`, `retention`, `license` | That settings page | Owners and Admins |
| `settings:billing` | Plan, credits, auto-reload, spending limit | Owners |

Visibility fails closed. Agent kinds go only to connections whose visibility
(the same `visibleAgents` set the DO holds for cases) includes the agent,
and only for agents of this organization. Settings kinds go by the role read
from `member` when the notice is sent (`apps/api/src/sync/notices.ts`,
`SETTINGS_AUDIENCE`). When Postgres can't answer, nobody hears anything.
Unknown kinds are dropped.

**Where notices come from.** The org API's after-write middleware
(`apps/api/src/index.ts`) maps the matched route template to kinds through
the `WRITES` table in `apps/api/src/sync/notices.ts`, resolving the agent
from the path. A new write route that changes a page adds a line there. A
route that deletes the row naming its agent (an eval suite) sets
`deletedFrom` on the request so the notice still names the agent. Writes
outside `/v1/orgs/{org}` call `pokeSync(env, org, kinds)` themselves: push
builds (`builds.ts`), settled eval cases and memory proposals
(`platform.ts`), GitHub installation webhooks (`settings:github`), the MCP
OAuth sign-in callback (`settings:integrations`), Autumn's auto-reload
webhooks (`settings:billing`), and Better Auth's members, invitations,
organization, API keys, group memberships and directory (SCIM) groups
(`auth.ts`, `AUTH_NOTICES` by audit action).

**The writer's own tab.** A successful write from a browser tab, which names
its origin in `x-preprocess-origin`, waits for the kinds its notice announces
and names them in `x-preprocess-changed` (space-separated); writes without an
origin (the SDK, the CLI) don't wait. The app refreshes those kinds in the
writing tab at once, through the same subscriptions, after the code that made
the write has run: what that code already refetched, or set from the answer,
since the answer came is left alone (`apps/app/src/lib/data-changed.ts`). The
origin is the tab's random id; the write's notice carries it back as `origin`,
only on the writer's own connections, and that tab skips it. The writer's
other tabs and everyone else hear the notice as before, and a notice without
an origin (a reconnect, a poke with no write behind it) is never skipped.
Server functions that write take `staleAfterWrite`, which forwards the id and
hands the kinds back. Better Auth's writes name no kinds and their notices
carry no origin, so the writer hears them like everyone else.

**In the app** (`apps/app/src/lib/sync/notice.ts`). The root opens the
org's sync socket on every page and runs one integration; pages opt in with
one line where their data is read. A subscription to `agents` or `settings`
covers every kind under it. Data on screen stays while it refetches, so there
is no spinner and scroll, selection, view and filters are untouched.

- A TanStack Query: `meta: { notices: ["settings:secrets"] }` on `useQuery`;
  an agent area alone (`deployments`) covers every agent's.
  Active queries refetch; inactive ones are marked stale.
- A route loader: `staticData: { notices: (match) => ["settings:groups"] }`;
  `match` has `params` and `loaderData`. Matching routes reload in place.
- Anything else: `useSyncNotice(organizationId, kinds, onChange)`.
- Under `/agents/$agentId`, `useAgentNotices(...areas)`
  (`features/agents/agent-notices.ts`) gives that agent's kinds; the app's
  `OrgAgent.id` is the slug, `agentId` the id notices name.

**Coverage.** Every surface that reads the API, what refreshes it, and how it
opts in. Row-synced surfaces get their rows from the socket; the notices
there cover what their loaders add.

| Surface | Reads | Refreshes on | Opt-in |
| --- | --- | --- | --- |
| Cases (`/cases`, an agent's Cases) | Synced cases; case access and directory | Rows; `directory`, `settings:groups`, `agents` | Route |
| Case room | Its synced case; room work and files | Rows | (row-synced) |
| Agents list | Synced agents; case rights | Rows; `directory`, `settings:groups` | Route |
| Inbox, Home | Synced rows; the case directory | Rows; `directory` | Query |
| Agent header (`/agents/$agentId`) | The agent and its production deployment | `agents:<id>` | Route |
| Agent Deployments | Deployments | `deployments:<id>` | Query |
| Agent Evaluations (suites, suite, run) | Suites, suite, run, deployments | `evaluations:<id>`, `deployments:<id>` | `useOrgJson` |
| Agent Memories | Accepted and proposed memories | `memories:<id>` | `useOrgJson` |
| Agent Training, a dataset | Datasets, dataset, preview, deployments, fields | `training:<id>`, `deployments:<id>` | Query |
| Agent Settings | Effective settings, network, requests | `agents:<id>` with `settings:defaults` / `settings:network`; `settings:guardrails` | Query |
| Organization (name, logo) | The root loader | `settings:organization` | Route (root) |
| People: Members, Groups, a group | Members, groups, a group | `directory`, `settings:members`, `settings:groups` | Query, route |
| Policies | Guardrail requests, defaults, network, sandboxes | `settings:guardrails`, `defaults`, `network`, `sandboxes` | Query |
| Models | Endpoints | `settings:models` | Query |
| Secrets | Secrets, agents | `settings:secrets`, `agents` | Query |
| API keys and webhooks | Keys, endpoints | `settings:api-keys`, `settings:webhooks` | Query |
| Integrations | GitHub installations and repositories, MCP servers and tools | `settings:github`, `settings:integrations` | Query |
| Identity | SSO, its groups, directory sync | `settings:sso`, `settings:groups`, `settings:directory-sync` | Query |
| Audit and data | Chain verification, retention, key names | `settings:audit-logs`, `settings:retention`, `settings:api-keys` | Query |
| OpenTelemetry export | `/settings/otel` | `settings:opentelemetry` | `useSyncNotice` |
| Billing | Billing, usage, spending, a plan change's preview | `settings:billing` (spending also `settings:guardrails`) | Query |
| License | The license | `settings:license` | Query |
| Sidebar notices | Billing, license, removed directory groups | `settings:billing`, `settings:license`, `settings:groups` and `settings:directory-sync` | Query |
| Role (nav, gates) | Active member, Developers membership | `directory` | Query |

Plain queries, refreshed by their own polling or on the next visit: run
observability, traces and logs (they change on every run), the audit log's
events, the training on/off switch (no write changes it), and Account (the
person's own session). A person's dismissals (sidebar notices, Home cards)
change only from that person's tab, which refreshes itself; notices name no
person, so there is no kind for them.

## Health

`GET /v1/sync/health` (`apps/api/src/sync/health.ts`) returns 503 when, in the
last 5 minutes, there were 5 or more publish, connect or access failures, or,
with 20 or more hellos, at least half of them needed a resync or found a gap.
The status page probes it, so its down and recovery alerts reach #alerts.

## Self-hosting

Nothing new to run: the DOs deploy from the same Alchemy stack, the triggers run
on the customer's own Postgres, and there is no logical replication.

## Tests

`apps/api/test/sync.test.ts` (protocol, isolation, revocation),
`sync-inbox-agents.test.ts` (agent rows by access, inbox items only to their
person and only of visible agents, across organizations, read marks, pokes
from API and platform writes),
`sync-notices.test.ts` (who hears which change notice, across roles,
agents and organizations), `home-sync.test.ts` (Home worked out from each
role's seed matches `GET /home`),
`sync-simulation.test.ts` (seeded faults: lost pokes, dropped frames,
reconnects, rebuilds) and `sync-large.test.ts` (30,000 cases).
