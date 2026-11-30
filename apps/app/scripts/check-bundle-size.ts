import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";

// The JavaScript every first load downloads before the app runs: the client
// entry chunk and the chunks it imports statically, gzipped. A pull request
// that grows it past the budget fails; raise the budget in
// bundle-budget.json only on purpose, in the same pull request.

const assets = path.resolve("dist/client/assets");
const budget = JSON.parse(
  await readFile(path.resolve("bundle-budget.json"), "utf8"),
) as { initialJsGzipBytes: number };

const names = await readdir(assets);
const entries = names.filter((name) => /^index-[\w-]+\.js$/.test(name));
if (entries.length !== 1)
  throw new Error(`Expected one client entry chunk, found ${entries.length}`);

const staticImport =
  /(?:^|[;}\s])import\s*(?:[\w$*{}\s,]+from\s*)?["']\.\/([\w.-]+\.js)["']/g;
const seen = new Map<string, number>();
const visit = async (name: string) => {
  if (seen.has(name)) return;
  const source = await readFile(path.join(assets, name));
  seen.set(name, gzipSync(source).length);
  for (const match of source.toString("utf8").matchAll(staticImport))
    await visit(match[1]);
};
await visit(entries[0]);

const total = [...seen.values()].reduce((sum, bytes) => sum + bytes, 0);
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
for (const [name, bytes] of [...seen].sort((a, b) => b[1] - a[1]))
  console.log(`${kb(bytes).padStart(9)}  ${name}`);
console.log(
  `Initial JavaScript: ${kb(total)} gzipped in ${seen.size} chunks; budget ${kb(budget.initialJsGzipBytes)}.`,
);
if (total > budget.initialJsGzipBytes) {
  console.error(
    `Over budget by ${kb(total - budget.initialJsGzipBytes)}. Load the new code lazily, or raise apps/app/bundle-budget.json on purpose.`,
  );
  process.exit(1);
}
