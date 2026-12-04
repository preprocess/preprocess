// Serves the oRPC Worker on a local port and runs CLI commands against it.
import { Miniflare } from "miniflare";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const mf = new Miniflare({ modules: true, script: readFileSync("dist/orpc.worker.js", "utf8"), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], port: 0 });
const base = new URL("/v1", await mf.ready).toString();
const run = (token: string, ...args: string[]) => {
  try {
    return execFileSync("node", ["dist/cli.mjs", ...args], { env: { ...process.env, PREPROCESS_API_URL: base, PREPROCESS_TOKEN: token }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    return (e as { stderr: string }).stderr;
  }
};
const key = "pp_cases:read,cases:write";
console.log("$ preprocess (no args)\n" + run(key));
console.log("$ preprocess cases list --status queued --limit 2 ->", run(key, "cases", "list", "--status", "queued", "--limit", "2").slice(0, 160).replace(/\s+/g, " "));
console.log("$ preprocess cases create --agent invoice-triage ->", run(key, "cases", "create", "--agent", "invoice-triage").replace(/\s+/g, " "));
console.log("$ preprocess cases create --agent 'Bad Slug' ->", run(key, "cases", "create", "--agent", "Bad Slug").trim());
console.log("$ preprocess cases approve (as key) ->", run(key, "cases", "approve", "--id", "case_1", "--approval", "appr_1").trim());
console.log("$ preprocess cases approve (as person) ->", run("user_1", "cases", "approve", "--id", "case_1", "--approval", "appr_1").replace(/\s+/g, " "));
await mf.dispose();
