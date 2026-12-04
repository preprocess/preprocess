import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

export interface ManifestTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly sideEffects: boolean;
}

export interface Manifest {
  readonly instructions: string;
  /** null: no turn limit. */
  readonly maxTurns: number | null;
  readonly tools: ReadonlyArray<ManifestTool>;
}

/** What a case stores at start, as CaseRuntime's case_meta does today. */
export interface Meta {
  readonly code: string;
  readonly manifest: Manifest;
}

/** The deployment as a Dynamic Worker: no network, like dispatch.ts with Outbound. */
export const loadDeployment = (loader: Cloudflare.WorkerLoader, code: string) =>
  loader.get(`deployment-${code.length}`, () => ({
    compatibilityDate: "2026-07-26",
    mainModule: "agent.js",
    modules: { "agent.js": code },
    globalOutbound: null,
  }));
