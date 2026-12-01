// Startup CPU (PLAT-178): Cloudflare refuses a Worker whose global scope takes
// too long to evaluate ("Script startup exceeded CPU time limit", code 10021),
// and it does so at deploy time, after the merge. This profiles each Worker's
// startup with `wrangler check startup` several times and fails when the p90
// of the CPU spent evaluating it is over budget, so a pull request finds out
// first. The profile runs locally, on a different CPU than Cloudflare's, so
// the budget is a trend guard well under Cloudflare's 1 s limit, not a copy
// of it.
//
//   node scripts/check-startup.ts        (after `pnpm build`)

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Measured on the GitHub runner, which reads about 1.3x this repository's dev
// machines: main's API was at p90 139 ms when this landed. The budget only
// ratchets down: when startup gets cheaper (PLAT-177's zod deferral), re-run
// this on the runner and set it to the new p90 plus about 20 ms.
const BUDGET_MS = 160;
const RUNS = 10;

// The app deploys its built server (infra/alchemy.run.ts). Its vite build
// leaves a deploy redirect that points wrangler at that build, so the app is
// profiled as built; wrangler bundles the API as it deploys it.
const workers = [
  { name: "api", pkg: "apps/api", cwd: "apps/api", args: [] },
  { name: "app", pkg: "apps/app", cwd: "apps/app", args: [] },
];

type Profile = {
  nodes: { id: number; callFrame: { functionName: string } }[];
  samples: number[];
  timeDeltas: number[];
};

// Sample i lasts until sample i + 1. Idle and unattributed (program) time is
// not the Worker's own CPU.
const cpuMs = (profile: Profile) => {
  const skip = new Set(
    profile.nodes
      .filter((n) => ["(idle)", "(program)"].includes(n.callFrame.functionName))
      .map((n) => n.id),
  );
  let us = 0;
  for (let i = 0; i < profile.samples.length - 1; i++)
    if (!skip.has(profile.samples[i]!)) us += profile.timeDeltas[i + 1]!;
  return us / 1000;
};

if (!existsSync("apps/app/.wrangler/deploy/config.json"))
  throw new Error(
    "apps/app has no fresh build: run `pnpm --filter @preprocess/app build` (a cached build doesn't restore wrangler's deploy redirect).",
  );

const dir = mkdtempSync(path.join(tmpdir(), "startup-"));
let over = false;
for (const worker of workers) {
  const runs: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const outfile = path.join(dir, `${worker.name}-${run}.cpuprofile`);
    execFileSync(
      path.resolve(worker.pkg, "node_modules/.bin/wrangler"),
      ["check", "startup", ...worker.args, "--outfile", outfile],
      { cwd: worker.cwd, stdio: "ignore" },
    );
    runs.push(cpuMs(JSON.parse(readFileSync(outfile, "utf8")) as Profile));
  }
  runs.sort((a, b) => a - b);
  const median = runs[Math.floor(RUNS / 2)]!;
  const p90 = runs[Math.ceil(RUNS * 0.9) - 1]!;
  const verdict = p90 > BUDGET_MS ? "over budget" : "ok";
  if (p90 > BUDGET_MS) over = true;
  console.log(
    `${worker.name}: startup CPU p90 ${p90.toFixed(1)} ms, median ${median.toFixed(1)} ms over ${RUNS} runs; budget ${BUDGET_MS} ms: ${verdict}`,
  );
}
if (over) process.exit(1);
