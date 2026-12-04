// Which packages make up a client bundle (gzip-free input bytes by package).
import { build } from "esbuild";
const name = process.argv[2]!;
const r = await build({ entryPoints: [`dist/client/${name}.entry.ts`], bundle: true, minify: true, format: "esm", platform: "browser", write: false, metafile: true, conditions: ["browser"], logLevel: "error" });
const by = new Map<string, number>();
for (const [f, o] of Object.entries(r.metafile.outputs)) for (const [i, v] of Object.entries(o.inputs)) {
  const m = i.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  by.set(m ? m[1]! : "own", (by.get(m ? m[1]! : "own") ?? 0) + v.bytesInOutput);
}
console.log(name, [...by].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${(v / 1024).toFixed(1)}K`).join(", "));
