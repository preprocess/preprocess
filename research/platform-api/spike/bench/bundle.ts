// Bundles each stack's Worker the way wrangler would (esm, workerd
// conditions, minified) and reports raw and gzip sizes.

import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync } from "node:fs";

export const STACKS = ["baseline", "hono", "orpc", "effect"] as const;

export const bundle = async (entry: string, out: string, platform: "neutral" | "browser" | "node" = "neutral") => {
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    minify: true,
    format: "esm",
    platform,
    target: "es2022",
    conditions: platform === "node" ? [] : ["workerd", "worker", "browser"],
    mainFields: platform === "node" ? ["module", "main"] : ["browser", "module", "main"],
    external: platform === "node" ? [] : ["node:*", "cloudflare:*"],
    logLevel: "error",
  });
  const code = readFileSync(out);
  return { bytes: code.length, gzip: gzipSync(code).length };
};

if (import.meta.main) {
  mkdirSync("dist", { recursive: true });
  for (const stack of STACKS) {
    const size = await bundle(`${stack}/worker.ts`, `dist/${stack}.worker.js`);
    console.log(`${stack.padEnd(9)} worker  ${(size.bytes / 1024).toFixed(1)} KiB min, ${(size.gzip / 1024).toFixed(1)} KiB gzip`);
  }
}
