// Lines of Fluid the app depends on: the modules apps/app imports from
// @preprocess/ui, plus everything they import inside Fluid.
//   cd apps/app && grep -rhoE 'from "@preprocess/ui/[^"]+"' src | sort -u \
//     | sed -E 's/from "@preprocess\/ui\///; s/"$//' \
//     | node ../../research/platform-frontend/bench/fluid-closure.cjs \
//         ../../research/platform-frontend/node_modules/@preprocess/ui/src
const fs = require("fs"),
  path = require("path");
const src = process.argv[2];
const used = fs.readFileSync(0, "utf8").trim().split(/\n/);
const resolve = (from, spec) => {
  let p = null;
  if (spec.startsWith("@preprocess/ui/")) p = path.join(src, spec.slice(15));
  else if (spec.startsWith(".")) p = path.resolve(path.dirname(from), spec);
  else if (spec === "#utils") p = path.join(src, "lib/utils");
  else if (spec.startsWith("#")) p = path.join(src, spec.slice(1));
  else return null;
  for (const e of [".tsx", ".ts", "/index.ts", "/index.tsx", ""])
    if (fs.existsSync(p + e) && fs.statSync(p + e).isFile()) return p + e;
  return null;
};
const seen = new Set();
const stack = used
  .map((u) => resolve(src + "/x", "@preprocess/ui/" + u))
  .filter(Boolean);
const ext = new Set();
while (stack.length) {
  const f = stack.pop();
  if (seen.has(f)) continue;
  seen.add(f);
  const t = fs.readFileSync(f, "utf8");
  for (const m of t.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
    const r = resolve(f, m[1]);
    if (r) stack.push(r);
    else if (!m[1].startsWith("."))
      ext.add(
        m[1]
          .split("/")
          .slice(0, m[1].startsWith("@") ? 2 : 1)
          .join("/"),
      );
  }
}
let total = 0;
const rows = [];
for (const f of seen) {
  const n = fs.readFileSync(f, "utf8").split("\n").length - 1;
  total += n;
  rows.push([n, path.relative(src, f)]);
}
const all = require("child_process")
  .execSync(
    "find " + src + ' -name "*.ts" -o -name "*.tsx" | xargs cat | wc -l',
  )
  .toString()
  .trim();
console.log(
  JSON.stringify({
    files: seen.size,
    lines: total,
    allLines: all,
    external: [...ext].sort(),
    notUsed: rows.length,
  }),
);
