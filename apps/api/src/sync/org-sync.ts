// One live sync Durable Object per organization (docs/design/11-live-sync.md).
//
// It holds a projection of the organization's synced rows in its SQLite,
// rebuilt from Postgres whenever it is lost, and serves it to the app's
// tabs over hibernating WebSockets. Postgres stays the source of truth: every
// change there is stamped with a gap-free, commit-ordered version (migration
// 0058), and this object reads changes after its cursor (pull). A poke from
// the API after a commit only says "pull now"; a lost poke delays a change
// until the next poke or alarm, never drops it.
//
// Each connection is sent only rows of the agents its person may see, by the
// rule in access.ts. When roles, groups or grants change, the organization's
// access version moves, and every connection's visibility is worked out
// again: rows it lost are deleted, rows it gained are sent. If visibility
// can't be worked out, the connection is closed (fail closed).
//
// Cases and agents are the organization's rows. Inbox items are per person
// and derived (apps/api/src/inbox.ts): when a change may touch someone's
// inbox, this object works out the inboxes of the people connected again,
// stores what changed at the current version, and sends each person only
// their own items, of agents they may see.

import { DurableObject } from "cloudflare:workers";
import { orgId, withOrg, withoutOrgRead } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import { member, session } from "@preprocess/db/schema/auth";
import {
  CLOSE,
  SNAPSHOT_CHUNK,
  SYNC_ENTITIES,
  type ChangeKind,
  type ClientMessage,
  type ServerMessage,
  type SyncDelete,
  type SyncEntity,
  type SyncInboxItem,
  type SyncRow,
} from "@preprocess/sync/protocol";
import { and, gt, inArray } from "drizzle-orm";

import { visibleAgents } from "../access.ts";
import type { OrgRole } from "../caller.ts";
import type { Env } from "../env.ts";
import { inboxItems, type InboxItem } from "../inbox.ts";
import { allAgents, casesAfter, changedRows, syncHead } from "./projection.ts";
import { reportSync } from "./health.ts";
import { mayHear } from "./notices.ts";

/** Changes read from Postgres per query. */
const PULL_BATCH = 1000;
/** Backfill page size. */
const BACKFILL_BATCH = 2000;
// The most rows a page carries as its first snapshot; more stream instead.
const SEED_MAX_ROWS = 1000;
/** While any tab is connected: pull, recheck access and sessions. */
export const ALARM_MS = 30_000;
/** Deletes kept for catch-up; older ones move the horizon. */
const TOMBSTONE_KEEP = 10_000;
// What the projection holds; another value rebuilds it (a new epoch).
// 2: cases and agents.
const SHAPE = "2";

type Entities = readonly SyncEntity[];

// The entities a hello asks for, in protocol order. Clients from before
// agents and the inbox were synced name none and keep cases only.
const entitiesOf = (asked: readonly string[] | undefined): Entities =>
  SYNC_ENTITIES.filter((e) => (asked ?? ["case"]).includes(e));

type Conn = {
  id: string;
  userId: string;
  sessionId: string;
  expiresAt: number;
  // null: every agent (Owner, Admin, Developers).
  agents: string[] | null;
  entities: Entities;
  cursor: number;
  ready: boolean;
};

type Attachment = { conn: string };

/** The browser tab a write came from, and its person. */
export type WriteOrigin = { tab: string; userId: string };

type StoredRow = {
  entity: string;
  id: string;
  agent_id: string;
  v: number;
  data: string | null;
};

// Whether a row of `agentId` is visible to `agents` (null: every agent).
// An org-wide guardrail request has no agent: only null sees it.
const sees = (agents: ReadonlySet<string> | null, agentId: string) =>
  agents === null || agents.has(agentId);

export class OrgSync extends DurableObject<Env> {
  #sql = this.ctx.storage.sql;
  #chain: Promise<unknown> = Promise.resolve();
  // The write chain, including a write only queued. A seed waits for this,
  // so it never overlaps a write, and it does not join the chain, so a write
  // queued behind in-flight seeds can't trap it.
  #writing: Promise<unknown> = Promise.resolve();
  // Seeds in flight. A write waits for them, so frames to a connection still
  // never interleave, and seeds don't wait for each other.
  #reads = 0;
  #readsDone: Promise<void> = Promise.resolve();
  #releaseReads: () => void = () => {};
  // One page load's seeds share a visibility read, so four of them don't each
  // ask Postgres. It dies when the turn ends, and a write never sees it.
  #seen: { userId: string; value: string[] | null | false } | null = null;
  // Inboxes worked out from Postgres since this object started (tests).
  #derived = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rows (
        entity TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL,
        v INTEGER NOT NULL, data TEXT, PRIMARY KEY (entity, id));
      CREATE INDEX IF NOT EXISTS rows_v ON rows (v);
      CREATE INDEX IF NOT EXISTS rows_agent ON rows (agent_id);
      CREATE TABLE IF NOT EXISTS conns (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL, agents TEXT, cursor INTEGER NOT NULL,
        ready INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inbox (
        user_id TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL,
        case_id TEXT, v INTEGER NOT NULL, data TEXT,
        PRIMARY KEY (user_id, id));
      CREATE INDEX IF NOT EXISTS inbox_v ON inbox (user_id, v);
      CREATE INDEX IF NOT EXISTS inbox_case ON inbox (case_id);
      CREATE TABLE IF NOT EXISTS inbox_current (user_id TEXT PRIMARY KEY);
    `);
    // Objects from before C2 have no entities column: their connections
    // keep cases only.
    try {
      this.#sql.exec("ALTER TABLE conns ADD COLUMN entities TEXT");
    } catch {
      // Already there.
    }
  }

  // Work that reads or moves the projection or a connection's cursor runs
  // one at a time, so frames to a connection never interleave. It also waits
  // for in-flight seed reads, which hold the same rows.
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(() => this.#readsDone).then(fn, fn);
    this.#writing = run.catch(() => {});
    this.#chain = this.#writing;
    return run;
  }

  // A seed read. Any number run together; none starts while a write is
  // running, and a write waits for the ones already running.
  #read<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#writing.then(async () => {
      if (this.#reads++ === 0) {
        this.#readsDone = new Promise((resolve) => {
          this.#releaseReads = resolve;
        });
      }
      try {
        return await fn();
      } finally {
        if (--this.#reads === 0) this.#releaseReads();
      }
    });
    return run;
  }

  #meta(key: string): string | null {
    const row = this.#sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
      .toArray()[0];
    return row?.value ?? null;
  }

  #setMeta(key: string, value: string | number) {
    this.#sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      String(value),
    );
  }

  #num(key: string) {
    return Number(this.#meta(key) ?? 0);
  }

  // The organization this object serves, fixed by the first call. A call
  // naming another organization is refused: one object never serves two.
  #claim(org: string) {
    const held = this.#meta("org");
    if (held === null) this.#setMeta("org", org);
    if (held === null || held === org) return true;
    console.error(JSON.stringify({ event: "sync.wrong_organization" }));
    return false;
  }

  get #org() {
    const org = this.#meta("org");
    if (!org) throw new Error("sync object has no organization");
    return orgId(org);
  }

  // A tab connects. The API Worker has already checked the session and the
  // membership; these headers come only from it, through the binding.
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/connect")
      return new Response("not found", { status: 404 });
    const org = request.headers.get("x-sync-org");
    const userId = request.headers.get("x-sync-user");
    const sessionId = request.headers.get("x-sync-session");
    const expiresAt = Number(request.headers.get("x-sync-expires"));
    if (!org || !userId || !sessionId || !expiresAt)
      return new Response("missing identity", { status: 400 });
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("expected websocket", { status: 426 });
    if (!this.#claim(org))
      return new Response("wrong organization", { status: 403 });
    const pair = new WebSocketPair();
    const id = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO conns (id, user_id, session_id, expires_at, agents, cursor, ready) VALUES (?, ?, ?, ?, NULL, 0, 0)",
      id,
      userId,
      sessionId,
      expiresAt,
    );
    this.ctx.acceptWebSocket(pair[1], [userId]);
    pair[1].serializeAttachment({ conn: id } satisfies Attachment);
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let message: ClientMessage;
    try {
      message = JSON.parse(
        typeof raw === "string" ? raw : new TextDecoder().decode(raw),
      ) as ClientMessage;
    } catch {
      ws.close(1003, "bad frame");
      return;
    }
    if (message.t !== "hello") return;
    await this.#serial(() => this.#hello(ws, message));
  }

  override webSocketClose(ws: WebSocket) {
    this.#forget(ws);
  }

  override webSocketError(ws: WebSocket) {
    this.#forget(ws);
  }

  #forget(ws: WebSocket) {
    const conn = this.#connId(ws);
    if (conn) this.#sql.exec("DELETE FROM conns WHERE id = ?", conn);
  }

  #connId(ws: WebSocket) {
    return (ws.deserializeAttachment() as Attachment | null)?.conn ?? null;
  }

  #conn(id: string): Conn | null {
    const row = this.#sql
      .exec<{
        id: string;
        user_id: string;
        session_id: string;
        expires_at: number;
        agents: string | null;
        entities: string | null;
        cursor: number;
        ready: number;
      }>("SELECT * FROM conns WHERE id = ?", id)
      .toArray()[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      sessionId: row.session_id,
      expiresAt: row.expires_at,
      agents: row.agents === null ? null : (JSON.parse(row.agents) as string[]),
      entities: entitiesOf(
        row.entities === null
          ? undefined
          : (JSON.parse(row.entities) as string[]),
      ),
      cursor: row.cursor,
      ready: row.ready === 1,
    };
  }

  #sockets(): { ws: WebSocket; conn: Conn }[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const id = this.#connId(ws);
      const conn = id ? this.#conn(id) : null;
      if (!conn) {
        ws.close(CLOSE.unauthorized, "unknown connection");
        return [];
      }
      return [{ ws, conn }];
    });
  }

  #send(ws: WebSocket, message: ServerMessage) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket is closing; its close event forgets it.
    }
  }

  #close(ws: WebSocket, code: number, reason: string) {
    this.#forget(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  /**
   * The API, after a commit that may have changed synced rows or access, and
   * with what else it changed (change notices) and the browser tab whose
   * write it was, if any.
   */
  async poke(
    org: string,
    kinds: readonly string[] = [],
    origin?: WriteOrigin,
  ): Promise<boolean> {
    if (!this.#claim(org)) return false;
    if (this.ctx.getWebSockets().length > 0)
      await this.#serial(async () => {
        await this.#pullAndSend();
        if (kinds.length) await this.#notify([...new Set(kinds)], origin);
      });
    return true;
  }

  // Send each connection the notices it may hear: agent kinds by the
  // agents it may see (already rechecked by the pull), and only for agents
  // of this organization; settings kinds by its person's role, read now.
  // When Postgres can't answer, nobody hears anything (fail closed); a lost
  // notice only delays a refresh. One poke is one write, so its notice names
  // the write's tab, which already refreshed what it changed, to the
  // writer's own connections; nobody else learns a tab's id, so nobody else
  // can make that tab skip a notice.
  async #notify(kinds: readonly string[], origin?: WriteOrigin) {
    const sockets = this.#sockets().filter((s) => s.conn.ready);
    if (!sockets.length) return;
    const named = [
      ...new Set(kinds.flatMap((kind) => kind.split(":").slice(1, 2))),
    ];
    let known: { agents: Set<string>; roles: Map<string, OrgRole> };
    try {
      known = await withOrg(this.env, this.#org, async (tx) => {
        const roles = await tx
          .select({ userId: member.userId, role: member.role })
          .from(member)
          .where(
            inArray(member.userId, [
              ...new Set(sockets.map((s) => s.conn.userId)),
            ]),
          );
        const ours = named.length
          ? await tx
              .select({ id: agents.id })
              .from(agents)
              .where(inArray(agents.id, named))
          : [];
        return {
          agents: new Set(ours.map((a) => a.id)),
          roles: new Map(roles.map((r) => [r.userId, r.role as OrgRole])),
        };
      });
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.notify_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      return;
    }
    for (const { ws, conn } of sockets) {
      const heard = kinds.filter(
        (kind): kind is ChangeKind =>
          mayHear(kind, conn.agents, known.roles.get(conn.userId)) &&
          (kind.startsWith("settings:") ||
            kind === "directory" ||
            known.agents.has(kind.slice(kind.indexOf(":") + 1))),
      );
      if (heard.length)
        this.#send(ws, {
          t: "changed",
          kinds: heard,
          ...(origin?.userId === conn.userId ? { origin: origin.tab } : {}),
        });
    }
  }

  override async alarm() {
    if (this.ctx.getWebSockets().length === 0) return;
    await this.#serial(async () => {
      await this.#pullAndSend(true);
      await this.#checkSessions();
    });
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  // People's visibility, by the rule in access.ts. null: not a member any
  // more. Throws when Postgres can't answer.
  async #access(
    userIds: string[],
  ): Promise<Map<string, string[] | null | false>> {
    return withOrg(this.env, this.#org, async (tx) => {
      const roles = await tx
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(inArray(member.userId, userIds));
      const result = new Map<string, string[] | null | false>(
        userIds.map((id) => [id, false]),
      );
      for (const { userId, role } of roles)
        result.set(
          userId,
          await visibleAgents(tx, {
            type: "person",
            userId,
            role: role as OrgRole,
          }),
        );
      return result;
    });
  }

  // Read what changed in Postgres after the cursor into the projection;
  // backfill it first when it is new or of an older shape. Works out again
  // the inboxes the changes may touch, of the people connected. Returns
  // whether access may have changed.
  async #pull(): Promise<boolean> {
    let epoch = this.#meta("epoch");
    if (epoch !== null && this.#meta("shape") !== SHAPE) {
      reportSync(this.env, "rebuild");
      await this.#rebuild();
      return true;
    }
    if (epoch === null) {
      await this.#backfill();
      epoch = this.#meta("epoch");
    }
    // Whose inbox may have changed: these people, or anyone.
    const touched = new Set<string>();
    let everyone = false;
    // A touched inbox is stale until it is worked out again, in the same
    // transaction that moves the cursor past what touched it.
    const touch = (who: string | null) => {
      if (who === null) everyone = true;
      else touched.add(who);
      if (who === null) this.#sql.exec("DELETE FROM inbox_current");
      else this.#sql.exec("DELETE FROM inbox_current WHERE user_id = ?", who);
    };
    for (;;) {
      const cursor = this.#num("cursor");
      const { head, changes } = await withOrg(
        this.env,
        this.#org,
        async (tx) => ({
          head: await syncHead(tx),
          changes: await changedRows(tx, cursor, PULL_BATCH),
        }),
      );
      if (head.version < cursor) {
        // Postgres is behind the projection (a restore): start a new epoch.
        reportSync(this.env, "rebuild");
        await this.#rebuild();
        return true;
      }
      this.ctx.storage.transactionSync(() => {
        for (const change of changes.changes) {
          if (change.entity === "inbox") {
            touch(change.id.startsWith("read:") ? change.id.slice(5) : null);
            continue;
          }
          // Inbox items show the agent's slug and the case's title.
          const before = change.data && this.#stored(change.entity, change.id);
          if (
            change.entity === "agent" &&
            before?.slug !== undefined &&
            before.slug !== change.data?.slug
          )
            touch(null);
          if (
            change.entity === "case" &&
            before &&
            before.title !== change.data?.title &&
            this.#sql
              .exec(
                "SELECT 1 FROM inbox WHERE case_id = ? AND data IS NOT NULL LIMIT 1",
                change.id,
              )
              .toArray().length
          )
            touch(null);
          this.#store(
            change.entity,
            change.id,
            change.version,
            change.entity === "case"
              ? change.data && {
                  agentId: change.data.agentId,
                  data: change.data,
                }
              : change.data && { agentId: change.data.id, data: change.data },
          );
        }
        if (changes.last !== null) this.#setMeta("cursor", changes.last);
        this.#pruneTombstones();
      });
      if (!changes.more) {
        const accessChanged = head.access !== this.#num("access");
        this.#setMeta("access", head.access);
        if (accessChanged) touch(null);
        const people = [
          ...new Set(
            this.#sockets()
              .filter(
                ({ conn }) =>
                  conn.ready &&
                  conn.entities.includes("inbox") &&
                  (everyone || touched.has(conn.userId)),
              )
              .map(({ conn }) => conn.userId),
          ),
        ];
        await this.#inboxes(people);
        return accessChanged;
      }
    }
  }

  #stored(
    entity: string,
    id: string,
  ): { slug?: string; title?: string | null } | null {
    const row = this.#sql
      .exec<{
        data: string | null;
      }>("SELECT data FROM rows WHERE entity = ? AND id = ?", entity, id)
      .toArray()[0];
    return row?.data
      ? (JSON.parse(row.data) as { slug?: string; title?: string | null })
      : null;
  }

  #store(
    entity: "case" | "agent",
    id: string,
    version: number,
    row: { agentId: string; data: unknown } | null,
  ) {
    if (row)
      this.#sql.exec(
        "INSERT INTO rows (entity, id, agent_id, v, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT (entity, id) DO UPDATE SET agent_id = excluded.agent_id, v = excluded.v, data = excluded.data",
        entity,
        id,
        row.agentId,
        version,
        JSON.stringify(row.data),
      );
    else
      this.#sql.exec(
        "UPDATE rows SET v = ?, data = NULL WHERE entity = ? AND id = ?",
        version,
        entity,
        id,
      );
  }

  // A person's stored inbox is current: nothing that may change it was
  // pulled since it was last worked out (#pull marks it stale).
  #inboxCurrent(userId: string) {
    return (
      this.#sql
        .exec("SELECT 1 FROM inbox_current WHERE user_id = ?", userId)
        .toArray().length > 0
    );
  }

  // A person's stored unread items, of agents they may see.
  #unread(userId: string, agents: string[] | null) {
    const seen = agents === null ? null : new Set(agents);
    return this.#sql
      .exec<{ agent_id: string }>(
        "SELECT agent_id FROM inbox WHERE user_id = ? AND data IS NOT NULL AND json_extract(data, '$.read') = 0",
        userId,
      )
      .toArray()
      .filter((row) => sees(seen, row.agent_id)).length;
  }

  // Work these people's inboxes out again from Postgres, with the inbox
  // route's own rules, and store what changed at the current version.
  // Returns each person's changes. Throws when Postgres can't answer.
  async #inboxes(
    userIds: readonly string[],
  ): Promise<Map<string, { upserts: StoredRow[]; deletes: StoredRow[] }>> {
    const changed = new Map<
      string,
      { upserts: StoredRow[]; deletes: StoredRow[] }
    >();
    if (!userIds.length) return changed;
    this.#derived += userIds.length;
    const items = await withOrg(this.env, this.#org, async (tx) => {
      const roles = await tx
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(inArray(member.userId, [...userIds]));
      const byUser = new Map<string, InboxItem[]>();
      for (const { userId, role } of roles)
        byUser.set(
          userId,
          await inboxItems(tx, {
            type: "person",
            userId,
            role: role as OrgRole,
          }),
        );
      return byUser;
    });
    const v = this.#num("cursor");
    this.ctx.storage.transactionSync(() => {
      for (const userId of userIds) {
        const held = new Map(
          this.#inboxRows(userId).map((r) => [r.id, r] as const),
        );
        const upserts: StoredRow[] = [];
        const deletes: StoredRow[] = [];
        // A person who isn't a member has no inbox; their tabs close.
        for (const item of items.get(userId) ?? []) {
          const { agentId, data } = syncInboxItem(item);
          const json = JSON.stringify(data);
          const before = held.get(item.key);
          held.delete(item.key);
          if (before?.data === json) continue;
          this.#sql.exec(
            "INSERT INTO inbox (user_id, id, agent_id, case_id, v, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, id) DO UPDATE SET agent_id = excluded.agent_id, case_id = excluded.case_id, v = excluded.v, data = excluded.data",
            userId,
            item.key,
            agentId,
            item.case?.id ?? null,
            v,
            json,
          );
          upserts.push({
            entity: "inbox",
            id: item.key,
            agent_id: agentId,
            v,
            data: json,
          });
        }
        for (const row of held.values()) {
          this.#sql.exec(
            "UPDATE inbox SET v = ?, data = NULL WHERE user_id = ? AND id = ?",
            v,
            userId,
            row.id,
          );
          deletes.push({ ...row, v, data: null });
        }
        if (upserts.length || deletes.length)
          changed.set(userId, { upserts, deletes });
        this.#sql.exec(
          "INSERT OR IGNORE INTO inbox_current (user_id) VALUES (?)",
          userId,
        );
      }
    });
    return changed;
  }

  // Keep the newest deletes; a client whose cursor is older than the ones
  // dropped gets a full snapshot instead of a catch-up.
  #pruneTombstones() {
    for (const table of ["rows", "inbox"] as const) {
      const count = this.#sql
        .exec<{
          n: number;
        }>(`SELECT count(*) AS n FROM ${table} WHERE data IS NULL`)
        .one().n;
      if (count <= TOMBSTONE_KEEP) continue;
      const edge = this.#sql
        .exec<{ v: number }>(
          `SELECT v FROM ${table} WHERE data IS NULL ORDER BY v DESC LIMIT 1 OFFSET ?`,
          TOMBSTONE_KEEP,
        )
        .one().v;
      this.#sql.exec(
        `DELETE FROM ${table} WHERE data IS NULL AND v <= ?`,
        edge,
      );
      this.#setMeta("horizon", Math.max(this.#num("horizon"), edge));
    }
  }

  // Fill an empty projection from Postgres. The head is read first, so any
  // change after it is pulled again afterwards; storing a row twice is
  // harmless. Inboxes fill as people connect.
  async #backfill() {
    const head = await withOrg(this.env, this.#org, syncHead);
    let after = "";
    for (;;) {
      const page = await withOrg(this.env, this.#org, (tx) =>
        casesAfter(tx, after, BACKFILL_BATCH),
      );
      this.ctx.storage.transactionSync(() => {
        for (const row of page)
          this.#store("case", row.data.id, row.version, {
            agentId: row.data.agentId,
            data: row.data,
          });
      });
      if (page.length < BACKFILL_BATCH) break;
      after = page.at(-1)!.data.id;
    }
    const agentRows = await withOrg(this.env, this.#org, allAgents);
    this.ctx.storage.transactionSync(() => {
      for (const row of agentRows)
        this.#store("agent", row.data.id, row.version, {
          agentId: row.data.id,
          data: row.data,
        });
      this.#setMeta("cursor", head.version);
      this.#setMeta("access", head.access);
      this.#setMeta("horizon", head.version);
      this.#setMeta("shape", SHAPE);
      this.#setMeta("epoch", crypto.randomUUID());
    });
    reportSync(this.env, "backfill");
  }

  // Throw the projection away and build it again. Connected tabs reconnect
  // and get the new epoch's snapshot.
  async #rebuild() {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM rows");
      this.#sql.exec("DELETE FROM inbox");
      this.#sql.exec("DELETE FROM inbox_current");
      for (const key of ["epoch", "cursor", "horizon", "access", "shape"])
        this.#sql.exec("DELETE FROM meta WHERE key = ?", key);
    });
    for (const { ws } of this.#sockets())
      this.#close(ws, CLOSE.rebuilding, "rebuilding");
    await this.#backfill();
  }

  // With `beat`, a connection with nothing new still gets an empty frame at
  // its cursor: a client that missed a frame sees the gap within one alarm.
  async #pullAndSend(beat = false) {
    const accessChanged = await this.#pull();
    if (accessChanged) await this.#recheckAccess();
    const cursor = this.#num("cursor");
    for (const { ws, conn } of this.#sockets()) {
      if (!conn.ready) continue;
      if (conn.cursor >= cursor) {
        if (beat)
          this.#send(ws, {
            t: "changes",
            from: conn.cursor,
            to: conn.cursor,
            upserts: [],
            deletes: [],
          });
        continue;
      }
      const { upserts, deletes } = this.#between(conn.cursor, cursor, conn);
      this.#send(ws, {
        t: "changes",
        from: conn.cursor,
        to: cursor,
        upserts,
        deletes,
      });
      this.#sql.exec(
        "UPDATE conns SET cursor = ? WHERE id = ?",
        cursor,
        conn.id,
      );
    }
  }

  // Rows changed in (from, to] that this connection's rows include: its
  // entities, of the agents it may see, and only its person's inbox.
  #between(
    from: number,
    to: number,
    conn: Pick<Conn, "agents" | "entities" | "userId">,
  ) {
    const shared = conn.entities.filter((e) => e !== "inbox");
    const stored = [
      ...(shared.length
        ? this.#sql
            .exec<StoredRow>(
              `SELECT * FROM rows WHERE v > ? AND v <= ? AND entity IN (${shared.map(() => "?").join(",")}) ORDER BY v`,
              from,
              to,
              ...shared,
            )
            .toArray()
        : []),
      ...(conn.entities.includes("inbox")
        ? this.#sql
            .exec<StoredRow>(
              "SELECT 'inbox' AS entity, id, agent_id, v, data FROM inbox WHERE user_id = ? AND v > ? AND v <= ? ORDER BY v",
              conn.userId,
              from,
              to,
            )
            .toArray()
        : []),
    ];
    const seen = conn.agents === null ? null : new Set(conn.agents);
    const upserts: SyncRow[] = [];
    const deletes: SyncDelete[] = [];
    for (const row of stored) {
      if (!sees(seen, row.agent_id)) continue;
      if (row.data === null)
        deletes.push({ entity: row.entity as SyncEntity, id: row.id });
      else upserts.push(this.#row(row));
    }
    return { upserts, deletes };
  }

  #row(row: StoredRow): SyncRow {
    return {
      entity: row.entity,
      id: row.id,
      v: row.v,
      data: JSON.parse(row.data!) as unknown,
    } as SyncRow;
  }

  // Live rows of these entities (cases and agents), by id, in pages.
  *#live(entities: Entities) {
    const shared = entities.filter((e) => e !== "inbox");
    if (!shared.length) return;
    let after = "";
    for (;;) {
      const page = this.#sql
        .exec<StoredRow>(
          `SELECT * FROM rows WHERE data IS NOT NULL AND id > ? AND entity IN (${shared.map(() => "?").join(",")}) ORDER BY id LIMIT ?`,
          after,
          ...shared,
          SNAPSHOT_CHUNK * 4,
        )
        .toArray();
      yield page;
      if (page.length < SNAPSHOT_CHUNK * 4) return;
      after = page.at(-1)!.id;
    }
  }

  // A person's live inbox rows.
  #inboxRows(userId: string) {
    return this.#sql
      .exec<StoredRow>(
        "SELECT 'inbox' AS entity, id, agent_id, v, data FROM inbox WHERE user_id = ? AND data IS NOT NULL ORDER BY id",
        userId,
      )
      .toArray();
  }

  *#storedRows(entities: Entities, userId: string) {
    for (const page of this.#live(entities)) yield* page;
    if (entities.includes("inbox")) yield* this.#inboxRows(userId);
  }

  // Everything a connection may see, in snapshot chunks.
  *#visibleRows(conn: Pick<Conn, "agents" | "entities" | "userId">) {
    const seen = conn.agents === null ? null : new Set(conn.agents);
    let chunk: SyncRow[] = [];
    for (const row of this.#storedRows(conn.entities, conn.userId)) {
      if (!sees(seen, row.agent_id)) continue;
      chunk.push(this.#row(row));
      if (chunk.length === SNAPSHOT_CHUNK) {
        yield chunk;
        chunk = [];
      }
    }
    if (chunk.length) yield chunk;
  }

  // Bring the projection up to date and work out what one person may see:
  // the agents, null for every agent, or false when they aren't a member.
  // The turn's shared visibility read. The first seed reads it; the others
  // reuse it until the turn's reads finish, so a later load reads fresh.
  async #seenVisibility(userId: string): Promise<string[] | null | false> {
    if (this.#seen?.userId === userId) return this.#seen.value;
    const value = await this.#visibility(userId);
    this.#seen = { userId, value };
    void this.#readsDone.then(() => {
      if (this.#seen?.userId === userId) this.#seen = null;
    });
    return value;
  }

  async #visibility(userId: string): Promise<string[] | null | false> {
    const accessChanged = await this.#pull();
    if (accessChanged) await this.#recheckAccess();
    return (await this.#access([userId])).get(userId) ?? null;
  }

  // Names what a connection may see, so a reconnecting client can say which
  // visibility its rows were sent under. Clients that keep inbox items
  // resync after any change of roles, groups or grants, which inboxes
  // depend on beyond the agents seen.
  #accessToken(agents: string[] | null, entities: Entities) {
    return accessToken(
      agents,
      entities.length === 1 && entities[0] === "case"
        ? null
        : `${entities.join(",")}${entities.includes("inbox") ? `@${this.#num("access")}` : ""}`,
    );
  }

  /**
   * The frames a hello with no epoch gets, for the page to render with
   * before its socket opens (design doc 11, Seeding), of only the entities
   * the page shows (`need`) among those the tab keeps: the socket's hello
   * asks for the rest after paint. Null when the person isn't a member, or
   * the page needs more cases than a page should carry; the socket sends
   * them then.
   */
  async seed(
    org: string,
    userId: string,
    asked?: readonly string[],
    need?: readonly string[],
    parallel = false,
  ): Promise<ServerMessage[] | null> {
    if (!this.#claim(org)) return null;
    const run = parallel ? this.#read.bind(this) : this.#serial.bind(this);
    return run(async () => {
      const visible = parallel
        ? await this.#seenVisibility(userId)
        : await this.#visibility(userId);
      if (visible === false) return null;
      const entities = entitiesOf(asked).filter((e) =>
        (need ?? ["case"]).includes(e),
      );
      if (entities.includes("inbox") && !this.#inboxCurrent(userId))
        await this.#inboxes([userId]);
      const epoch = this.#meta("epoch")!;
      const frames: ServerMessage[] = [];
      let cases = 0;
      for (const rows of this.#visibleRows({
        agents: visible,
        entities,
        userId,
      })) {
        cases += rows.filter((r) => r.entity === "case").length;
        if (cases > SEED_MAX_ROWS) return null;
        frames.push({ t: "rows", rows });
      }
      // The sidebar's unread count, from the stored inbox only while it is
      // current: working it out would make every page pay for the inbox.
      const unread = this.#inboxCurrent(userId)
        ? this.#unread(userId, visible)
        : undefined;
      return [
        { t: "reset", epoch },
        ...frames,
        {
          t: "ready",
          epoch,
          cursor: this.#num("cursor"),
          access: await this.#accessToken(visible, entities),
          entities,
          ...(unread !== undefined && { unread }),
        },
      ];
    });
  }

  async #hello(ws: WebSocket, hello: ClientMessage) {
    const id = this.#connId(ws);
    const conn = id ? this.#conn(id) : null;
    if (!conn) return this.#close(ws, CLOSE.unauthorized, "unknown connection");
    const entities = entitiesOf(hello.entities);
    // What the client keeps but holds none of (its page's seed carried only
    // what the page showed): their snapshot comes with the catch-up.
    const missing = entities.filter((e) => hello.missing?.includes(e));
    const held = entities.filter((e) => !missing.includes(e));
    let agents: string[] | null;
    let caught: { upserts: StoredRow[]; deletes: StoredRow[] } | undefined;
    try {
      const visible = await this.#visibility(conn.userId);
      if (visible === false)
        return this.#close(ws, CLOSE.unauthorized, "not a member");
      agents = visible;
      // A person nobody was connected as may have a stale inbox: work it
      // out now, so the catch-up carries what changed while away.
      if (entities.includes("inbox") && !this.#inboxCurrent(conn.userId))
        caught = (await this.#inboxes([conn.userId])).get(conn.userId);
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.hello_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      return this.#close(ws, CLOSE.accessUnknown, "access unknown");
    }
    reportSync(this.env, "hello");
    const epoch = this.#meta("epoch")!;
    const cursor = this.#num("cursor");
    const horizon = this.#num("horizon");
    const access = await this.#accessToken(agents, entities);
    const next = { agents, entities, userId: conn.userId };
    // Resuming needs the same epoch, a cursor whose deletes are still kept,
    // and the visibility the client's rows were sent under.
    const resume =
      hello.epoch === epoch &&
      hello.access === (await this.#accessToken(agents, held)) &&
      hello.cursor >= horizon &&
      hello.cursor <= cursor;
    if (!resume) {
      if (hello.epoch !== null) reportSync(this.env, "resync");
      this.#send(ws, { t: "reset", epoch });
      for (const rows of this.#visibleRows(next))
        this.#send(ws, { t: "rows", rows });
    } else {
      if (hello.epoch !== null && hello.cursor < conn.cursor)
        reportSync(this.env, "gap");
      // A known connection whose visibility changed while it was away gets
      // what it lost and gained as part of its catch-up.
      const { upserts, deletes } = this.#between(hello.cursor, cursor, {
        ...next,
        entities: held,
      });
      if (held.includes("inbox")) {
        const seen = agents === null ? null : new Set(agents);
        for (const row of caught?.upserts ?? [])
          if (sees(seen, row.agent_id)) upserts.push(this.#row(row));
        for (const row of caught?.deletes ?? [])
          deletes.push({ entity: "inbox", id: row.id });
      }
      for (const rows of this.#visibleRows({ ...next, entities: missing }))
        upserts.push(...rows);
      for (let i = 0; i < Math.max(upserts.length, 1); i += SNAPSHOT_CHUNK)
        this.#send(ws, {
          t: "rows",
          rows: upserts.slice(i, i + SNAPSHOT_CHUNK),
          ...(i === 0 && { deletes }),
        });
    }
    this.#send(ws, { t: "ready", epoch, cursor, access });
    this.#sql.exec(
      "UPDATE conns SET agents = ?, entities = ?, cursor = ?, ready = 1 WHERE id = ?",
      agents === null ? null : JSON.stringify(agents),
      JSON.stringify(entities),
      cursor,
      conn.id,
    );
  }

  // Roles, groups or grants changed: work out every connection's visibility
  // again and send each the rows it lost and gained. Its person's inbox was
  // worked out again by the pull; it gets all of it, and every item deleted
  // so far. A connection whose visibility can't be worked out is closed.
  async #recheckAccess() {
    const sockets = this.#sockets().filter((s) => s.conn.ready);
    if (!sockets.length) return;
    let access: Map<string, string[] | null | false>;
    try {
      access = await this.#access([
        ...new Set(sockets.map((s) => s.conn.userId)),
      ]);
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.access_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      for (const { ws } of sockets)
        this.#close(ws, CLOSE.accessUnknown, "access unknown");
      return;
    }
    for (const { ws, conn } of sockets) {
      const next = access.get(conn.userId);
      if (next === false || next === undefined) {
        this.#close(ws, CLOSE.unauthorized, "not a member");
        continue;
      }
      const before = conn.agents === null ? null : new Set(conn.agents);
      const after = next === null ? null : new Set(next);
      const deletes: SyncDelete[] = [];
      const upserts: SyncRow[] = [];
      if (
        before !== null &&
        (after === null || [...after].some((a) => !before.has(a)))
      ) {
        for (const page of this.#live(conn.entities))
          for (const row of page)
            if (!sees(before, row.agent_id) && sees(after, row.agent_id))
              upserts.push(this.#row(row));
      }
      if (after !== null)
        for (const page of this.#live(conn.entities))
          for (const row of page)
            if (sees(before, row.agent_id) && !sees(after, row.agent_id))
              deletes.push({ entity: row.entity as SyncEntity, id: row.id });
      if (conn.entities.includes("inbox")) {
        for (const row of this.#inboxRows(conn.userId))
          if (sees(after, row.agent_id)) upserts.push(this.#row(row));
          else deletes.push({ entity: "inbox", id: row.id });
        for (const { id } of this.#sql
          .exec<{
            id: string;
          }>(
            "SELECT id FROM inbox WHERE user_id = ? AND data IS NULL",
            conn.userId,
          )
          .toArray())
          deletes.push({ entity: "inbox", id });
      }
      this.#send(ws, {
        t: "changes",
        from: conn.cursor,
        to: conn.cursor,
        upserts,
        deletes,
        access: await this.#accessToken(next ?? null, conn.entities),
      });
      this.#send(ws, { t: "changed", kinds: ["directory"] });
      this.#sql.exec(
        "UPDATE conns SET agents = ? WHERE id = ?",
        next === null ? null : JSON.stringify(next),
        conn.id,
      );
    }
  }

  // Close tabs whose session expired or was signed out.
  async #checkSessions() {
    const sockets = this.#sockets();
    if (!sockets.length) return;
    const now = Date.now();
    const ids = [...new Set(sockets.map((s) => s.conn.sessionId))];
    let live: Set<string>;
    try {
      live = new Set(
        (
          await withoutOrgRead(this.env, "sync sessions", (tx) =>
            tx
              .select({ id: session.id })
              .from(session)
              .where(
                and(
                  inArray(session.id, ids),
                  gt(session.expiresAt, new Date(now)),
                ),
              ),
          )
        ).map((s) => s.id),
      );
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.sessions_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      for (const { ws } of sockets)
        this.#close(ws, CLOSE.accessUnknown, "access unknown");
      return;
    }
    for (const { ws, conn } of sockets)
      if (!live.has(conn.sessionId) || conn.expiresAt <= now)
        this.#close(ws, CLOSE.unauthorized, "session ended");
  }

  /** Tests: the projection's state. */
  inspect() {
    const count = (sql: string) => this.#sql.exec<{ n: number }>(sql).one().n;
    return {
      epoch: this.#meta("epoch"),
      cursor: this.#num("cursor"),
      horizon: this.#num("horizon"),
      rows: count(
        "SELECT count(*) AS n FROM rows WHERE entity = 'case' AND data IS NOT NULL",
      ),
      agents: count(
        "SELECT count(*) AS n FROM rows WHERE entity = 'agent' AND data IS NOT NULL",
      ),
      inbox: count("SELECT count(*) AS n FROM inbox WHERE data IS NOT NULL"),
      connections: this.ctx.getWebSockets().length,
      inboxDerivations: this.#derived,
    };
  }

  /** Tests and operators: drop the projection and build it again. */
  async rebuild(org: string) {
    if (!this.#claim(org)) return false;
    await this.#serial(() => this.#rebuild());
    return true;
  }
}

// An inbox item as a row: groups by id, agents by id and slug, never names
// of people or emails. The agent decides who may see it; an org-wide
// guardrail request has none.
const syncInboxItem = (
  item: InboxItem,
): { agentId: string; data: SyncInboxItem } => ({
  agentId: item.case?.agent.id ?? item.guardrail?.agent?.id ?? "",
  data: {
    id: item.key,
    kind: item.kind,
    at: item.at,
    read: item.read,
    case: item.case && {
      id: item.case.id,
      agentId: item.case.agent.id,
      agentSlug: item.case.agent.slug,
      title: item.case.title,
      status: item.case.status,
    },
    groupId: item.group?.id ?? null,
    message: item.message,
    approval: item.approval,
    guardrail: item.guardrail && {
      id: item.guardrail.id,
      agentId: item.guardrail.agent?.id ?? null,
      agentSlug: item.guardrail.agent?.slug ?? null,
      change: item.guardrail.change,
      reason: item.guardrail.reason,
      requestedBy: item.guardrail.requestedBy,
    },
    review: item.review,
  },
});

// Names what a connection may see, so a reconnecting client can say which
// visibility its rows were sent under. Opaque to the client. Without
// `more` (a client keeping cases only) it is what it was before C2.
const accessToken = async (agents: string[] | null, more: string | null) => {
  if (agents === null && more === null) return "all";
  const seen = agents === null ? "*" : [...agents].sort().join(",");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(more === null ? seen : `${seen}|${more}`),
  );
  return [...new Uint8Array(digest).slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

export const orgSync = (env: Env, org: string) =>
  env.ORG_SYNC.get(env.ORG_SYNC.idFromName(org));
