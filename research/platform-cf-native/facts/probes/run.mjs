import { Miniflare } from "miniflare";
import { writeFileSync, readdirSync, statSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";

const RESULTS = new URL("../results/", import.meta.url).pathname;
mkdirSync(RESULTS, { recursive: true });
const only = process.argv[2];
const COMPAT = "2026-07-30";

function env() {
  return {
    node: process.version,
    nproc: os.cpus().length,
    cpuModel: os.cpus()[0]?.model,
    arch: process.arch,
    miniflare: JSON.parse(readFileSync(new URL("./node_modules/miniflare/package.json", import.meta.url))).version,
    wrangler: JSON.parse(readFileSync(new URL("./node_modules/wrangler/package.json", import.meta.url))).version,
    workerd: execSync(new URL("./node_modules/miniflare/node_modules/@cloudflare/workerd-linux-64/bin/workerd", import.meta.url).pathname + " --version").toString().trim(),
    ranAt: new Date().toISOString(),
  };
}

function mk(compat, persist) {
  return new Miniflare({
    modules: true,
    scriptPath: new URL("./src/worker.js", import.meta.url).pathname,
    compatibilityDate: compat,
    durableObjects: {
      FTS: { className: "FtsDO", useSQLite: true },
      PITR: { className: "PitrDO", useSQLite: true },
      DEL: { className: "DeleteAllDO", useSQLite: true },
      LIM: { className: "LimitsDO", useSQLite: true },
      WS: { className: "WsDO", useSQLite: true },
    },
    d1Databases: ["DB"],
    durableObjectsPersist: persist,
    d1Persist: persist,
  });
}

async function rpc(mf, ns, name, method, ...args) {
  if (process.env.DEBUG) console.log("rpc", ns, name, method, JSON.stringify(args).slice(0, 80));
  const r = await mf.dispatchFetch("http://probe/rpc", { method: "POST", body: JSON.stringify({ ns, name, method, args }) });
  const j = await r.json();
  if (!j.ok) throw new Error(method + ": " + j.error);
  return j.result;
}
const now = () => Number(process.hrtime.bigint()) / 1e6;
function pct(a, p) { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; }
function stats(a) { return { n: a.length, p50: +pct(a, 50).toFixed(3), p95: +pct(a, 95).toFixed(3), max: +Math.max(...a).toFixed(3), mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3) }; }
function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function walk(dir, root = dir) { const out = []; for (const f of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, f.name); if (f.isDirectory()) out.push(...walk(p, root)); else out.push({ path: p.slice(root.length), bytes: statSync(p).size }); } return out; }

async function insertAll(mf, name, n) {
  const CH = 5000; let ms = 0; let last;
  for (let i = 0; i < n; i += CH) { const t = now(); last = await rpc(mf, "FTS", name, "insert", i, Math.min(CH, n - i)); ms += now() - t; }
  return { ms: +ms.toFixed(1), rowsPerSec: Math.round(n / (ms / 1000)), size: last.size };
}

async function timeQueries(mf, name, qs) {
  for (const q of qs.slice(0, 20)) await rpc(mf, "FTS", name, "query", q.q, q.kind);
  const byKind = {}; const all = []; let hits = 0;
  for (const q of qs) { const t = now(); const n = await rpc(mf, "FTS", name, "query", q.q, q.kind); const d = now() - t; all.push(d); (byKind[q.kind + (q.sub ? ":" + q.sub : "")] ||= []).push(d); hits += n; }
  return { overall: stats(all), byKind: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, stats(v)])), meanRowsReturned: +(hits / qs.length).toFixed(1) };
}

async function fts() {
  const persist = "/tmp/cfprobe-fts"; rmSync(persist, { recursive: true, force: true });
  const mf = mk(COMPAT, persist);
  const out = { env: env(), compatibilityDate: COMPAT, method: "Miniflare dispatchFetch -> Worker -> DO RPC per call; wall time measured in Node with process.hrtime; each query is one request; noop baseline reported separately", scales: {} };
  out.clockInsideDO = await rpc(mf, "FTS", "clock", "clockCheck");
  const noop = []; for (let i = 0; i < 220; i++) { const t = now(); await rpc(mf, "FTS", "noop", "noop"); if (i >= 20) noop.push(now() - t); }
  out.noopBaseline = stats(noop);
  for (const N of [10000, 100000]) {
    const s = {};
    const plain = "plain-" + N;
    await rpc(mf, "FTS", plain, "setup", "none");
    s.insertNoFts = await insertAll(mf, plain, N);
    s.infoNoFts = await rpc(mf, "FTS", plain, "info");
    let t = now(); const b = await rpc(mf, "FTS", plain, "buildFts", "unicode61"); s.buildFtsRebuild = { ms: +(now() - t).toFixed(1), sizeBefore: b.before, sizeAfter: b.after, ftsOverheadBytes: b.after - b.before, ftsOverheadPct: +(100 * (b.after - b.before) / b.before).toFixed(1) };
    t = now(); s.optimize = { ...(await rpc(mf, "FTS", plain, "optimize")), ms: +(now() - t).toFixed(1) };
    s.infoWithFts = await rpc(mf, "FTS", plain, "info");
    delete s.infoWithFts.compileOptions;
    const terms = await rpc(mf, "FTS", plain, "sampleTerms", N);
    s.termBuckets = { high: terms.high.slice(0, 5), mid: terms.mid.slice(0, 5), rare: terms.rare.slice(0, 5), counts: { high: terms.high.length, mid: terms.mid.length, rare: terms.rare.length } };
    const r = prng(42); const pick = (a) => a[Math.floor(r() * a.length)].term;
    const qs = [];
    for (let i = 0; i < 25; i++) qs.push({ kind: "match", sub: "single-high", q: pick(terms.high) });
    for (let i = 0; i < 25; i++) qs.push({ kind: "match", sub: "single-mid", q: pick(terms.mid) });
    for (let i = 0; i < 20; i++) qs.push({ kind: "match", sub: "single-rare", q: pick(terms.rare) });
    for (let i = 0; i < 50; i++) qs.push({ kind: "match", sub: "and-2", q: pick(terms.mid) + " " + pick(terms.high) });
    for (let i = 0; i < 30; i++) qs.push({ kind: "match", sub: "prefix", q: pick(terms.mid).slice(0, 3) + "*" });
    for (let i = 0; i < 30; i++) qs.push({ kind: "match", sub: "or-2", q: pick(terms.mid) + " OR " + pick(terms.mid) });
    for (let i = 0; i < 20; i++) qs.push({ kind: "match", sub: "column-agent", q: "agent_slug:" + ["invoices", "claims", "support", "kyc", "contracts"][i % 5] + " " + pick(terms.mid) });
    s.queries200 = await timeQueries(mf, plain, qs);
    const countQs = qs.slice(0, 70).map(q => ({ ...q, kind: "count" }));
    s.countMatches = await timeQueries(mf, plain, countQs);
    s.likeNoIndex50 = await timeQueries(mf, plain, terms.mid.slice(0, 50).map(x => ({ kind: "like", q: x.term.slice(1, 5) })));
    t = now(); const dropped = await rpc(mf, "FTS", plain, "dropFts"); s.afterDropFtsAndVacuum = { ...dropped, ms: +(now() - t).toFixed(1) };

    const trig = "trig-" + N;
    await rpc(mf, "FTS", trig, "setup", "trigger");
    s.insertWithFtsTriggers = await insertAll(mf, trig, N);
    s.insertWithFtsTriggers.slowdownVsNoFts = +(s.insertWithFtsTriggers.ms / s.insertNoFts.ms).toFixed(2);

    const tri = "tri-" + N;
    await rpc(mf, "FTS", tri, "setup", "none");
    const triIns = await insertAll(mf, tri, N);
    t = now(); const tb = await rpc(mf, "FTS", tri, "buildFts", "trigram");
    s.trigram = { buildMs: +(now() - t).toFixed(1), sizeBefore: tb.before, sizeAfter: tb.after, overheadPct: +(100 * (tb.after - tb.before) / tb.before).toFixed(1) };
    const subs = terms.mid.slice(0, 100).map(x => x.term.slice(1, 5));
    s.trigram.substringMatch100 = await timeQueries(mf, tri, subs.map(q => ({ kind: "match", q: '"' + q + '"' })));
    s.trigram.likeAccelerated100 = await timeQueries(mf, tri, subs.map(q => ({ kind: "like", q })));
    out.scales[N] = s;
    console.log("done", N, JSON.stringify({ insert: s.insertNoFts, fts: s.buildFtsRebuild, q: s.queries200.overall }));
  }
  out.sqliteVersion = (await rpc(mf, "FTS", "plain-10000", "info")).version;
  out.files = walk(persist).filter(f => f.bytes > 0);
  await mf.dispose();
  writeFileSync(RESULTS + "fts5" + (process.env.RUN ? "-run" + process.env.RUN : "") + ".json", JSON.stringify(out, null, 2));
}

async function pitr() {
  const out = { env: env(), compatibilityDate: COMPAT };
  const mf = mk(COMPAT, false);
  out.result = await rpc(mf, "PITR", "p1", "probe");
  await mf.dispose();
  writeFileSync(RESULTS + "pitr.json", JSON.stringify(out, null, 2));
}

async function deleteAll() {
  const out = { env: env(), runs: {} };
  for (const compat of ["2026-07-30", "2026-02-23"]) {
    const persist = "/tmp/cfprobe-del-" + compat; rmSync(persist, { recursive: true, force: true });
    const mf = mk(compat, persist);
    const res = await rpc(mf, "DEL", "d1", "run");
    res.filesAfterDeleteAll = walk(persist);
    await mf.dispose();
    out.runs[compat] = res;
  }
  writeFileSync(RESULTS + "deleteall.json", JSON.stringify(out, null, 2));
}

async function limits() {
  const out = { env: env(), compatibilityDate: COMPAT, note: "Local workerd/miniflare enforcement only; production may differ" };
  const mf = mk(COMPAT, false);
  out.doSqlite = await rpc(mf, "LIM", "l1", "probe");
  out.d1 = await (await mf.dispatchFetch("http://probe/d1")).json();
  await mf.dispose();
  writeFileSync(RESULTS + "limits.json", JSON.stringify(out, null, 2));
}

async function ws() {
  const out = { env: env(), compatibilityDate: COMPAT, note: "Local workerd/miniflare only; Node-side client is miniflare's WebSocket bridge" };
  const mf = mk(COMPAT, false);
  const open = async (q) => {
    const r = await mf.dispatchFetch("http://probe/ws?" + q, { headers: { Upgrade: "websocket" } });
    if (!r.webSocket) return { status: r.status, body: await r.text() };
    const ws = r.webSocket; ws.accept();
    const queue = []; let waiter = null;
    ws.addEventListener("message", (e) => { if (waiter) { const w = waiter; waiter = null; w(e.data); } else queue.push(e.data); });
    ws.addEventListener("close", (e) => { const m = "__closed " + e.code + " " + e.reason; if (waiter) { const w = waiter; waiter = null; w(m); } else queue.push(m); });
    const next = (ms = 15000) => queue.length ? Promise.resolve(queue.shift()) : new Promise((res) => { waiter = res; setTimeout(() => { if (waiter === res) { waiter = null; res("__timeout"); } }, ms); });
    return { ws, next };
  };
  const summarize = (m) => typeof m === "string" ? (m.length > 200 ? "string(" + m.length + ")" : m) : "binary(" + m.byteLength + ")";
  const tags10 = JSON.stringify(Array.from({ length: 10 }, (_, i) => "t" + i));
  const tags11 = JSON.stringify(Array.from({ length: 11 }, (_, i) => "t" + i));
  const c10 = await open("name=a&tags=" + encodeURIComponent(tags10)); out.tags10 = c10.ws ? "accepted" : c10;
  const c11 = await open("name=a&tags=" + encodeURIComponent(tags11)); out.tags11 = c11.ws ? "accepted" : c11;
  const c256 = await open("name=a&tags=" + encodeURIComponent(JSON.stringify(["x".repeat(256)]))); out.tagLen256 = c256.ws ? "accepted" : c256;
  const c257 = await open("name=a&tags=" + encodeURIComponent(JSON.stringify(["x".repeat(257)]))); out.tagLen257 = c257.ws ? "accepted" : c257;
  const c = await open("name=b&auto=1&tags=" + encodeURIComponent(JSON.stringify(["t0"])));
  out.attachments = {};
  for (const n of [2000, 2048, 2049, 16000, 16384, 16385, 262144]) { c.ws.send("attach:" + n); out.attachments[n] = JSON.parse(await c.next()); }
  c.ws.send("ping"); out.autoResponsePingReply = await c.next();
  c.ws.send("info"); out.infoAfterAutoResponse = JSON.parse(await c.next());
  out.clientToDO = {};
  for (const n of [1048576, 1048577, 33554432, 33554433]) { try { c.ws.send("c".repeat(n)); out.clientToDO[n] = summarize(await c.next(20000)); } catch (e) { out.clientToDO[n] = "client send error: " + e.message; } }
  out.doToClient = {};
  const c2 = await open("name=b2");
  for (const n of [1048577, 33554432, 33554433]) { try { c2.ws.send("echo:" + n); out.doToClient[n] = summarize(await c2.next(20000)); } catch (e) { out.doToClient[n] = "error: " + e.message; } }
  await mf.dispose();
  writeFileSync(RESULTS + "websocket.json", JSON.stringify(out, null, 2));
}

const all = { fts, pitr, deleteAll, limits, ws };
let failed = false;
for (const [k, f] of Object.entries(all)) { if (only && only !== k) continue; const t = now(); try { await f(); console.log(k, "ok", (now() - t).toFixed(0) + "ms"); } catch (e) { failed = true; console.log(k, "FAILED", e.stack); } }
process.exit(failed ? 1 : 0);
