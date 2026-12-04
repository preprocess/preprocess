import { DurableObject } from "cloudflare:workers";

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DOMAIN = ["invoice","refund","claim","policy","contract","renewal","payment","shipment","customer","escalation","warranty","dispute","account","password","onboarding","cancellation","subscription","delivery","damaged","missing","approval","compliance","audit","receipt","vendor","supplier","purchase","order","tracking","balance"];
const SYL = ["ka","lo","mi","ne","su","ta","ri","po","ve","da","shi","ro","an","el","or","um","ix","ba","ze","qu"];
function buildVocab() {
  const r = prng(7);
  const v = [...DOMAIN];
  while (v.length < 5000) {
    const n = 2 + Math.floor(r() * 3);
    let w = "";
    for (let i = 0; i < n; i++) w += SYL[Math.floor(r() * SYL.length)];
    v.push(w);
  }
  return v;
}
const VOCAB = buildVocab();
const SLUGS = Array.from({ length: 20 }, (_, i) => "agent-" + ["invoices","claims","support","kyc","contracts"][i % 5] + "-" + i);
function word(r) { return VOCAB[Math.floor(VOCAB.length * Math.pow(r(), 2.5))]; }
function sentence(r, n) { const out = []; for (let i = 0; i < n; i++) out.push(word(r)); return out.join(" "); }
function row(i) {
  const r = prng(1000003 * (i + 1));
  return {
    id: i + 1,
    case_id: "case_" + (i + 1).toString(36).padStart(8, "0"),
    title: sentence(r, 6 + Math.floor(r() * 5)),
    agent_slug: SLUGS[Math.floor(r() * SLUGS.length)],
    status: ["open","waiting","done","failed"][Math.floor(r() * 4)],
    created_at: 1767225600000 + i * 60000,
    answer: sentence(r, 45 + Math.floor(r() * 30)),
  };
}

export class FtsDO extends DurableObject {
  sql() { return this.ctx.storage.sql; }
  setup(mode, tokenizer) {
    const sql = this.sql();
    sql.exec("CREATE TABLE IF NOT EXISTS cases (id INTEGER PRIMARY KEY, case_id TEXT NOT NULL, title TEXT NOT NULL, agent_slug TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, answer TEXT NOT NULL)");
    if (mode === "trigger") {
      this.createFts(tokenizer);
      sql.exec("CREATE TRIGGER IF NOT EXISTS cases_ai AFTER INSERT ON cases BEGIN INSERT INTO cases_fts(rowid, title, agent_slug, answer) VALUES (new.id, new.title, new.agent_slug, new.answer); END");
      sql.exec("CREATE TRIGGER IF NOT EXISTS cases_ad AFTER DELETE ON cases BEGIN INSERT INTO cases_fts(cases_fts, rowid, title, agent_slug, answer) VALUES ('delete', old.id, old.title, old.agent_slug, old.answer); END");
      sql.exec("CREATE TRIGGER IF NOT EXISTS cases_au AFTER UPDATE ON cases BEGIN INSERT INTO cases_fts(cases_fts, rowid, title, agent_slug, answer) VALUES ('delete', old.id, old.title, old.agent_slug, old.answer); INSERT INTO cases_fts(rowid, title, agent_slug, answer) VALUES (new.id, new.title, new.agent_slug, new.answer); END");
    }
    return { size: sql.databaseSize };
  }
  createFts(tokenizer) {
    const tok = tokenizer === "trigram" ? ", tokenize='trigram'" : "";
    this.sql().exec("CREATE VIRTUAL TABLE IF NOT EXISTS cases_fts USING fts5(title, agent_slug, answer, content='cases', content_rowid='id'" + tok + ")");
  }
  insert(from, count) {
    const sql = this.sql();
    let bytes = 0;
    this.ctx.storage.transactionSync(() => {
      for (let i = from; i < from + count; i++) {
        const x = row(i);
        bytes += x.title.length + x.answer.length + x.agent_slug.length + x.case_id.length;
        sql.exec("INSERT INTO cases (id, case_id, title, agent_slug, status, created_at, answer) VALUES (?,?,?,?,?,?,?)", x.id, x.case_id, x.title, x.agent_slug, x.status, x.created_at, x.answer);
      }
    });
    return { size: sql.databaseSize, textBytes: bytes };
  }
  buildFts(tokenizer) {
    const sql = this.sql();
    const before = sql.databaseSize;
    this.createFts(tokenizer);
    sql.exec("INSERT INTO cases_fts(cases_fts) VALUES ('rebuild')");
    return { before, after: sql.databaseSize };
  }
  optimize() {
    const sql = this.sql();
    sql.exec("INSERT INTO cases_fts(cases_fts) VALUES ('optimize')");
    return { size: sql.databaseSize };
  }
  dropFts() {
    const sql = this.sql();
    sql.exec("DROP TABLE IF EXISTS cases_fts");
    const afterDrop = sql.databaseSize;
    let vacuum;
    try { sql.exec("VACUUM"); vacuum = "ok"; } catch (e) { vacuum = "ERR " + String(e.message || e); }
    let incremental;
    try { sql.exec("PRAGMA incremental_vacuum"); incremental = "ok"; } catch (e) { incremental = "ERR " + String(e.message || e); }
    return { sizeAfterDrop: afterDrop, vacuum, incremental, sizeAfterVacuumAttempts: sql.databaseSize };
  }
  vacuum() { try { this.sql().exec("VACUUM"); return { ok: true, size: this.sql().databaseSize }; } catch (e) { return { error: String(e), size: this.sql().databaseSize }; } }
  info() {
    const sql = this.sql();
    const out = { size: sql.databaseSize };
    for (const [k, q] of Object.entries({ version: "SELECT sqlite_version() AS v", rows: "SELECT count(*) AS v FROM cases", pageSize: "PRAGMA page_size", pageCount: "PRAGMA page_count" })) {
      try { out[k] = sql.exec(q).toArray()[0]; } catch (e) { out[k] = "ERR " + String(e); }
    }
    try { out.tables = sql.exec("SELECT type, name FROM sqlite_master ORDER BY name").toArray(); } catch (e) { out.tables = String(e); }
    try { out.compileOptions = sql.exec("PRAGMA compile_options").toArray().map(r => Object.values(r)[0]); } catch (e) { out.compileOptions = "ERR " + String(e); }
    try { sql.exec("CREATE VIRTUAL TABLE IF NOT EXISTS cases_vocab USING fts5vocab(cases_fts, 'row')"); out.vocabTop = sql.exec("SELECT term, doc FROM cases_vocab ORDER BY doc DESC LIMIT 3").toArray(); sql.exec("DROP TABLE cases_vocab"); } catch (e) { out.fts5vocab = "ERR " + String(e); }
    return out;
  }
  query(q, kind) {
    const sql = this.sql();
    if (kind === "like") return sql.exec("SELECT id FROM cases WHERE answer LIKE ? LIMIT 20", "%" + q + "%").toArray().length;
    if (kind === "count") return sql.exec("SELECT count(*) AS n FROM cases_fts WHERE cases_fts MATCH ?", q).one().n;
    return sql.exec("SELECT c.id, c.case_id, c.title, c.agent_slug FROM cases_fts JOIN cases c ON c.id = cases_fts.rowid WHERE cases_fts MATCH ? ORDER BY rank LIMIT 20", q).toArray().length;
  }
  sampleTerms(n) {
    const sql = this.sql();
    sql.exec("CREATE VIRTUAL TABLE IF NOT EXISTS cases_vocab USING fts5vocab(cases_fts, 'row')");
    const q = (order, off, lim) => sql.exec("SELECT term, doc FROM cases_vocab WHERE length(term) >= 4 ORDER BY doc " + order + ", term LIMIT ? OFFSET ?", lim, off).toArray();
    const out = { high: q("DESC", 0, 50), mid: q("DESC", 1000, 200), rare: q("ASC", 0, 200) };
    sql.exec("DROP TABLE cases_vocab");
    return out;
  }
  noop() { return 0; }
  clockCheck() {
    const t0 = Date.now(); const p0 = performance.now();
    let x = 0; for (let i = 0; i < 3e7; i++) x = (x + i) % 1000003;
    return { dateDelta: Date.now() - t0, perfDelta: performance.now() - p0, x };
  }
}

export class PitrDO extends DurableObject {
  async probe() {
    const s = this.ctx.storage;
    const out = {};
    s.sql.exec("CREATE TABLE IF NOT EXISTS t (v INTEGER)");
    s.sql.exec("INSERT INTO t VALUES (1)");
    const tryIt = async (name, fn) => { try { out[name] = { ok: true, value: await fn() }; } catch (e) { out[name] = { ok: false, error: String(e && e.stack ? e.message : e), name: e && e.name }; } };
    await tryIt("typeof", () => ({ getCurrentBookmark: typeof s.getCurrentBookmark, getBookmarkForTime: typeof s.getBookmarkForTime, onNextSessionRestoreBookmark: typeof s.onNextSessionRestoreBookmark }));
    await tryIt("getCurrentBookmark", () => s.getCurrentBookmark());
    await tryIt("getBookmarkForTime", () => s.getBookmarkForTime(Date.now() - 1000));
    await tryIt("onNextSessionRestoreBookmark", () => s.onNextSessionRestoreBookmark(out.getCurrentBookmark?.value ?? "0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b"));
    return out;
  }
}

export class DeleteAllDO extends DurableObject {
  snapshot() {
    const s = this.ctx.storage;
    let tables; try { tables = s.sql.exec("SELECT type, name FROM sqlite_master ORDER BY name").toArray(); } catch (e) { tables = "ERR " + e; }
    const counts = {};
    for (const t of ["orders", "events"]) { try { counts[t] = s.sql.exec("SELECT count(*) AS n FROM " + t).one().n; } catch (e) { counts[t] = "ERR " + String(e.message || e); } }
    return { tables, counts, databaseSize: s.sql.databaseSize };
  }
  async run() {
    const s = this.ctx.storage;
    s.sql.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY, body TEXT)");
    s.sql.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, kind TEXT, at INTEGER)");
    s.sql.exec("CREATE INDEX events_kind ON events(kind)");
    for (let i = 0; i < 2000; i++) { s.sql.exec("INSERT INTO orders (body) VALUES (?)", "x".repeat(200)); s.sql.exec("INSERT INTO events (kind, at) VALUES (?, ?)", "k" + (i % 7), i); }
    for (let i = 0; i < 10; i++) await s.put("key" + i, { i });
    const alarmAt = Date.now() + 3600_000;
    await s.setAlarm(alarmAt);
    const before = { ...this.snapshot(), alarm: await s.getAlarm(), kvKeys: (await s.list()).size };
    await s.deleteAll();
    const after = { ...this.snapshot(), alarm: await s.getAlarm(), kvKeys: (await s.list()).size };
    let reuse;
    try { s.sql.exec("CREATE TABLE again (v)"); s.sql.exec("INSERT INTO again VALUES (1)"); reuse = { ok: true, size: s.sql.databaseSize }; } catch (e) { reuse = { ok: false, error: String(e) }; }
    return { alarmSetFor: alarmAt, before, after, reuseAfterDeleteAll: reuse };
  }
  async wipe() { await this.ctx.storage.deleteAll(); await this.ctx.storage.deleteAlarm(); return { size: this.ctx.storage.sql.databaseSize }; }
  async alarm() {}
}

export class LimitsDO extends DurableObject {
  async probe() {
    const sql = this.ctx.storage.sql;
    const s = this.ctx.storage;
    const out = {};
    const t = (name, fn) => { try { const v = fn(); out[name] = { ok: true, ...(v !== undefined ? { v } : {}) }; } catch (e) { out[name] = { ok: false, error: String(e.message || e).slice(0, 300) }; } };
    for (const n of [100, 101, 2000, 2001]) t("columns_" + n, () => { sql.exec("DROP TABLE IF EXISTS c"); sql.exec("CREATE TABLE c (" + Array.from({ length: n }, (_, i) => "c" + i).join(",") + ")"); });
    for (const n of [100, 101, 999, 1000, 32766, 32767, 100000]) t("boundParams_" + n, () => sql.exec("SELECT count(*) AS n FROM (SELECT 1) WHERE 1 IN (" + Array.from({ length: n }, () => "?").join(",") + ")", ...Array.from({ length: n }, () => 1)).one().n);
    for (const n of [100000, 100001, 1000000]) t("statementBytes_" + n, () => { const head = "SELECT 1 /*"; const tail = "*/"; sql.exec(head + "x".repeat(n - head.length - tail.length) + tail).one(); });
    sql.exec("CREATE TABLE IF NOT EXISTS big (v)");
    for (const n of [1000000, 2000000, 2000001, 2097152, 2097153]) t("stringBytes_" + n, () => { sql.exec("INSERT INTO big VALUES (?)", "a".repeat(n)); });
    for (const n of [2000000, 2000001]) t("blobBytes_" + n, () => { sql.exec("INSERT INTO big VALUES (?)", new Uint8Array(n).buffer); });
    for (const n of [2048, 2049]) { try { await s.put("k".repeat(n), 1); out["kvKeyBytes_" + n] = { ok: true }; } catch (e) { out["kvKeyBytes_" + n] = { ok: false, error: String(e.message || e).slice(0, 300) }; } }
    for (const n of [131072, 131073, 2097152, 2097153]) { try { await s.put("v" + n, "a".repeat(n - 16)); out["kvValueApproxBytes_" + n] = { ok: true }; } catch (e) { out["kvValueApproxBytes_" + n] = { ok: false, error: String(e.message || e).slice(0, 300) }; } }
    t("pragmaList", () => ["journal_mode", "page_size", "max_page_count", "foreign_keys", "auto_vacuum"].map(p => { try { return [p, sql.exec("PRAGMA " + p).toArray()]; } catch (e) { return [p, "ERR " + String(e.message || e).slice(0, 120)]; } }));
    t("attach", () => sql.exec("ATTACH DATABASE ':memory:' AS m"));
    t("beginTransaction", () => sql.exec("BEGIN TRANSACTION"));
    t("jsonExt", () => sql.exec("SELECT json_extract('{\"a\":[1,2]}', '$.a[1]') AS v").one().v);
    t("mathExt", () => sql.exec("SELECT sqrt(16) AS v").one().v);
    t("rtree", () => sql.exec("CREATE VIRTUAL TABLE r USING rtree(id, x0, x1)"));
    t("fts4", () => sql.exec("CREATE VIRTUAL TABLE f4 USING fts4(a)"));
    t("trigram", () => { sql.exec("CREATE VIRTUAL TABLE tg USING fts5(a, tokenize='trigram')"); sql.exec("INSERT INTO tg VALUES ('refund escalation')"); return sql.exec("SELECT count(*) AS n FROM tg WHERE tg MATCH 'scal'").one().n + "/" + sql.exec("SELECT count(*) AS n FROM tg WHERE a LIKE '%efun%'").one().n; });
    t("trigramCaseSensitiveOpt", () => sql.exec("CREATE VIRTUAL TABLE tg2 USING fts5(a, tokenize='trigram case_sensitive 1 remove_diacritics 1')"));
    t("porter", () => { sql.exec("CREATE VIRTUAL TABLE pt USING fts5(a, tokenize='porter unicode61')"); sql.exec("INSERT INTO pt VALUES ('refunds were escalated')"); return sql.exec("SELECT count(*) AS n FROM pt WHERE pt MATCH 'escalate'").one().n; });
    return out;
  }
}

export class WsDO extends DurableObject {
  async fetch(req) {
    const url = new URL(req.url);
    const pair = new WebSocketPair();
    const tags = JSON.parse(url.searchParams.get("tags") || "[]");
    try { this.ctx.acceptWebSocket(pair[1], tags); } catch (e) { return Response.json({ acceptError: String(e.message || e) }, { status: 400 }); }
    if (url.searchParams.get("auto")) this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async webSocketMessage(ws, msg) {
    const len = typeof msg === "string" ? msg.length : msg.byteLength;
    if (typeof msg === "string" && msg.startsWith("attach:")) {
      const n = Number(msg.slice(7));
      try { ws.serializeAttachment({ s: "a".repeat(n) }); const back = ws.deserializeAttachment(); ws.send(JSON.stringify({ attach: n, ok: true, backLen: back.s.length })); }
      catch (e) { ws.send(JSON.stringify({ attach: n, ok: false, error: String(e.message || e) })); }
      return;
    }
    if (msg === "info") { ws.send(JSON.stringify({ sockets: this.ctx.getWebSockets().length, tagged: this.ctx.getWebSockets("t0").length, tags: this.ctx.getTags(ws), autoTs: this.ctx.getWebSocketAutoResponseTimestamp(ws) })); return; }
    if (typeof msg === "string" && msg.startsWith("echo:")) { const n = Number(msg.slice(5)); try { ws.send("b".repeat(n)); } catch (e) { ws.send(JSON.stringify({ sendError: String(e.message || e), n })); } return; }
    ws.send(JSON.stringify({ received: len }));
  }
  async webSocketClose(ws, code, reason) { try { ws.close(code, reason); } catch {} }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") return env.WS.getByName(url.searchParams.get("name") || "ws").fetch(req);
    if (url.pathname === "/d1") {
      const out = {};
      const t = async (k, f) => { try { out[k] = { ok: true, v: await f() }; } catch (e) { out[k] = { ok: false, error: String(e.message || e).slice(0, 300) }; } };
      await t("fts5", async () => { await env.DB.exec("CREATE VIRTUAL TABLE IF NOT EXISTS f USING fts5(a)"); await env.DB.prepare("INSERT INTO f VALUES (?)").bind("refund escalation").run(); return (await env.DB.prepare("SELECT count(*) AS n FROM f WHERE f MATCH 'refund'").first()).n; });
      await t("trigram", () => env.DB.exec("CREATE VIRTUAL TABLE IF NOT EXISTS g USING fts5(a, tokenize='trigram')"));
      for (const n of [100, 101, 1000, 32766, 32767]) await t("boundParams_" + n, () => env.DB.prepare("SELECT count(*) AS n FROM (SELECT 1) WHERE 1 IN (" + Array.from({ length: n }, () => "?").join(",") + ")").bind(...Array.from({ length: n }, () => 1)).first());
      await t("withSession", async () => { const s = env.DB.withSession("first-primary"); await s.prepare("SELECT 1").first(); return { bookmark: s.getBookmark() }; });
      return Response.json(out);
    }
    const { ns, name, method, args = [] } = await req.json();
    try {
      const stub = env[ns].getByName(name);
      return Response.json({ ok: true, result: await stub[method](...args) });
    } catch (e) {
      return Response.json({ ok: false, error: String(e && e.message || e) });
    }
  },
};
