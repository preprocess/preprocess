# 11. Live sync

Synced surfaces read their rows from one live connection per browser tab and
organization, and compute every view, filter, group and count in the tab. Cases
is the first such surface. There is no second read path: when the pipe is down
the surface shows its last rows and says it is reconnecting.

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
  `case_assignees`) stamp a gap-free per-organization version into
  `sync_changes` at commit, using the `sync_heads` row of the organization.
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
| `hello {epoch, cursor, access}` | client → server | Start or restart after a gap. |
| `reset {epoch}` | server → client | Drop every row; a snapshot follows. |
| `rows {rows, deletes?}` | server → client | Snapshot or catch-up chunk (500 rows). |
| `ready {epoch, cursor, access}` | server → client | Snapshot or catch-up complete. |
| `changes {from, to, upserts, deletes, access?}` | server → client | Live changes in (from, to]. |
| `directory` | server → client | People or groups changed; refetch the directory. |

Close codes: 4401 unauthorized (session ended), 4403 access unknown, 4409
rebuilding. A client that sees `from` differ from its cursor sends `hello`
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
non-members or above 1,000 visible rows; then the socket's own snapshot
fills the page as before. Members get a seed only of what they may see.

The app Worker passes `/v1/*` and `/api/auth/*` to the API Worker before
TanStack Start, so the socket upgrade and API calls pay for no router work.

## Invariants

1. Versions are gap-free per organization; a client never skips one silently.
2. A connection never holds a row its person may not see after the access
   change is processed.
3. One organization's DO never serves another organization (a wrong
   organization gets 403).
4. An update never resets the person's scroll, selection, view or filters:
   rows are keyed by id and views are computed locally.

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
`sync-simulation.test.ts` (seeded faults: lost pokes, dropped frames,
reconnects, rebuilds) and `sync-large.test.ts` (30,000 cases).
