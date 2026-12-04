// Latency of session lookup (cookie, bearer) and API key verify per
// configuration, measured from Node against `wrangler dev` on the same
// machine. Writes results/bench.json. Usage:
//   node scripts/bench.mjs [baseUrl] [calls=500] [warmup=100]
import { writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import os from "node:os";

const BASE = process.argv[2] ?? "http://127.0.0.1:8787";
const CALLS = Number(process.argv[3] ?? 500);
const WARMUP = Number(process.argv[4] ?? 100);
const VARIANTS = (process.env.VARIANTS ?? "plain,cookie,kv,perreq").split(",");

const parseCookies = (res, jar) => {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
};
const cookie = (jar) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
const req = async (variant, path, { method = "GET", body, jar, headers = {} } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: { "x-variant": variant, origin: "http://localhost:8787", ...(body ? { "content-type": "application/json" } : {}), ...(jar?.size ? { cookie: cookie(jar) } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (jar) parseCookies(res, jar);
  const text = await res.text();
  return { res, text };
};

const setup = async (variant) => {
  const run = variant + "-" + Date.now().toString(36);
  const email = `bench-${run}@example.test`;
  const jar = new Map();
  await req(variant, "/api/auth/sign-in/magic-link", { method: "POST", body: { email, callbackURL: "/" }, jar });
  const { token } = JSON.parse((await req(variant, `/spike/magic-token?email=${encodeURIComponent(email)}`)).text);
  const verify = await req(variant, `/api/auth/magic-link/verify?token=${token}&callbackURL=/`, { jar });
  const bearer = verify.res.headers.get("set-auth-token");
  const org = JSON.parse((await req(variant, "/api/auth/organization/create", { method: "POST", body: { name: run, slug: run }, jar })).text);
  const key = JSON.parse((await req(variant, "/api/auth/api-key/create", { method: "POST", body: { name: "bench", organizationId: org.id }, jar })).text);
  // One get-session so the cookie-cache variant holds its session_data cookie.
  await req(variant, "/api/auth/get-session", { jar });
  if (!bearer || !org.id || !key.key) throw new Error(`setup failed for ${variant}: ${JSON.stringify({ bearer, org, key }).slice(0, 400)}`);
  return { jar, bearer, key: key.key };
};

const ops = (s) => ({
  "get-session (cookie)": (v) => req(v, "/api/auth/get-session", { headers: { cookie: cookie(s.jar) } }),
  "get-session (bearer)": (v) => req(v, "/api/auth/get-session", { headers: { authorization: `Bearer ${s.bearer}` } }),
  "api key verify": (v) => req(v, "/spike/verify-api-key", { method: "POST", body: { key: s.key } }),
  "noop (HTTP baseline)": (v) => req(v, "/spike/noop", { method: "POST", body: {} }),
});

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const summarize = (samples) => {
  const ms = samples.map((s) => s.ms).sort((a, b) => a - b);
  const count = (k) => {
    const m = {};
    for (const s of samples) m[s[k]] = (m[s[k]] ?? 0) + 1;
    return m;
  };
  return {
    n: ms.length,
    p50: +pct(ms, 50).toFixed(3),
    p95: +pct(ms, 95).toFixed(3),
    p99: +pct(ms, 99).toFixed(3),
    mean: +(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(3),
    d1QueriesPerCall: count("d1"),
    kvOpsPerCall: count("kv"),
    statuses: count("status"),
  };
};
const timed = async (fn, variant) => {
  const t = performance.now();
  const { res, text } = await fn(variant);
  const ms = performance.now() - t;
  const ok = res.status === 200 && text !== "null" && !text.includes('"valid":false');
  return { ms, d1: Number(res.headers.get("x-d1-queries")), kv: Number(res.headers.get("x-kv-ops")), status: ok ? res.status : `bad-${res.status}` };
};
const runSequential = async (fn, variant, n) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await timed(fn, variant));
  return out;
};
const runConcurrent = async (fn, variant, n, c) => {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: c }, async () => {
    while (next++ < n) out.push(await timed(fn, variant));
  }));
  return out;
};

const sqlOf = async (variant, fn) => {
  const { res } = await fn(variant);
  return res.headers.get("x-d1-sql");
};

const machine = {
  nproc: os.availableParallelism(),
  cpu: os.cpus()[0]?.model,
  arch: process.arch,
  lscpuModel: execSync("lscpu | grep 'Model name' || true").toString().trim(),
  node: process.version,
  wrangler: execSync("npx wrangler --version").toString().trim(),
};
const results = { startedAt: new Date().toISOString(), machine, calls: CALLS, warmup: WARMUP, method: "Node fetch to wrangler dev (workerd, local D1/KV) on 127.0.0.1; latency = client-observed round trip; sequential then 10 concurrent clients sharing the same N", variants: {} };

for (const variant of VARIANTS) {
  const s = await setup(variant);
  results.variants[variant] = {};
  for (const [name, fn] of Object.entries(ops(s))) {
    if (name.startsWith("noop") && variant !== VARIANTS[0]) continue;
    await runSequential(fn, variant, WARMUP);
    const seq = summarize(await runSequential(fn, variant, CALLS));
    const conc = summarize(await runConcurrent(fn, variant, CALLS, 10));
    const sql = await sqlOf(variant, (v) => {
      const f = ops(s)[name];
      return f === undefined ? null : (async () => {
        const res = await fetch(BASE + (name.startsWith("api") ? "/spike/verify-api-key" : name.startsWith("noop") ? "/spike/noop" : "/api/auth/get-session"), {
          method: name.startsWith("api") || name.startsWith("noop") ? "POST" : "GET",
          headers: { "x-variant": v, "x-debug-sql": "1", "content-type": "application/json",
            ...(name.includes("cookie") ? { cookie: cookie(s.jar) } : {}),
            ...(name.includes("bearer") ? { authorization: `Bearer ${s.bearer}` } : {}) },
          body: name.startsWith("api") ? JSON.stringify({ key: s.key }) : name.startsWith("noop") ? "{}" : undefined,
        });
        await res.text();
        return { res };
      })();
    });
    results.variants[variant][name] = { sequential: seq, concurrency10: conc, sql: sql ? JSON.parse(sql) : [] };
    console.log(variant.padEnd(7), name.padEnd(22), "seq p50/p95", seq.p50, seq.p95, "| c10 p50/p95", conc.p50, conc.p95, "| d1", JSON.stringify(seq.d1QueriesPerCall), "kv", JSON.stringify(seq.kvOpsPerCall), JSON.stringify(seq.statuses));
  }
}
results.finishedAt = new Date().toISOString();
mkdirSync("results", { recursive: true });
writeFileSync(process.env.OUT ?? "results/bench.json", JSON.stringify(results, null, 2));
