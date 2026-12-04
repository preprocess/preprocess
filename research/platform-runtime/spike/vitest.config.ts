import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

const bench = process.env.BENCH === "1";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { BENCH_BURST: process.env.BENCH_BURST ?? "10000" } },
    }),
  ],
  test: {
    exclude: bench ? configDefaults.exclude : [...configDefaults.exclude, "test/bench.test.ts"],
    testTimeout: 600_000,
    hookTimeout: 120_000,
  },
});
