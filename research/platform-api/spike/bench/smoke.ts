// Loads each bundled Worker in Miniflare (local workerd) and calls every
// operation once, checking statuses and the auth rules.

import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";

const stacks = process.argv.slice(2).length ? process.argv.slice(2) : ["hono", "orpc", "effect"];
const base = "http://api.local/v1/orgs/org_1";
const person = { authorization: "Bearer user_1", "content-type": "application/json" };
const key = { authorization: "Bearer pp_cases:read,cases:write", "content-type": "application/json" };
const calls: [string, string, string, Record<string, string>, unknown, number][] = [
  ["listCases", "GET", "/cases?limit=3&status=running", person, undefined, 200],
  ["listCases bad enum", "GET", "/cases?status=nope", person, undefined, 400],
  ["getCase", "GET", "/cases/case_1", person, undefined, 200],
  ["createCase", "POST", "/cases", { ...key, "idempotency-key": "k1" }, { agent: "invoice-triage", text: "hi" }, 202],
  ["createCase bad slug", "POST", "/cases", key, { agent: "Bad Slug" }, 400],
  ["editAnswers", "PATCH", "/cases/case_1/answers", key, { changes: [{ path: "a", value: 1 }] }, 200],
  ["editAnswers empty", "PATCH", "/cases/case_1/answers", key, { changes: [] }, 400],
  ["approve as key", "POST", "/cases/case_1/approvals/appr_1/approve", key, {}, 403],
  ["approve as person", "POST", "/cases/case_1/approvals/appr_1/approve", person, {}, 200],
  ["cancelCase", "POST", "/cases/case_1/cancel", key, undefined, 200],
  ["deleteCase without scope", "DELETE", "/cases/case_1", key, undefined, 403],
  ["deleteCase", "DELETE", "/cases/case_1", person, undefined, 204],
  ["runEvalSuite", "POST", "/eval-suites/s1/runs", person, undefined, 202],
  ["getEvalRun", "GET", "/eval-runs/run_s1", person, undefined, 200],
  ["promoteDeployment", "POST", "/agents/a/deployments/d/promote", person, undefined, 200],
];

for (const stack of stacks) {
  const mf = new Miniflare({
    modules: true,
    script: readFileSync(`dist/${stack}.worker.js`, "utf8"),
    compatibilityDate: "2026-08-01",
    compatibilityFlags: ["nodejs_compat"],
  });
  const results: string[] = [];
  let failures = 0;
  for (const [name, method, path, headers, body, want] of calls) {
    const res = await mf.dispatchFetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    const ok = res.status === want;
    if (!ok) failures++;
    results.push(`  ${ok ? "ok  " : "FAIL"} ${name}: ${res.status}${ok ? "" : ` (want ${want}) ${text.slice(0, 200)}`}`);
    if (name.includes("bad") || name.includes("empty") || name === "approve as key") results.push(`       body: ${text.slice(0, 160)}`);
  }
  const doc = await mf.dispatchFetch("http://api.local/v1/openapi.json");
  results.push(`  openapi.json: ${doc.status}`);
  console.log(`${stack}: ${failures} failures\n${results.join("\n")}`);
  await mf.dispose();
}
