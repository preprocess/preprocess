// MCP straight from the oRPC contract: no OpenAPI round trip, the meta is
// typed, and a tool call runs the same procedure in process (same middleware,
// same scope check) instead of re-entering the Worker over HTTP.

import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { createRouterClient } from "@orpc/server";
import type { AnyContractProcedure, AnyContractRouter } from "@orpc/contract";
import type { Meta } from "../orpc/contract.ts";
import type { ToolSource } from "./core.ts";
import type { Caller } from "../shared/stub.ts";

const converter = new ZodToJsonSchemaConverter();

export type OrpcToolSource = ToolSource & { path: string[]; shape: { params: string[]; query: string[]; body: string[] } };

type Leaf = { path: string[]; procedure: AnyContractProcedure };
const leaves = (router: AnyContractRouter, path: string[] = []): Leaf[] =>
  "~orpc" in router
    ? [{ path, procedure: router as AnyContractProcedure }]
    : Object.entries(router).flatMap(([k, v]) => leaves(v as AnyContractRouter, [...path, k]));

export const sourcesFromOrpc = async (contract: AnyContractRouter) => {
  const out: OrpcToolSource[] = [];
  for (const { path, procedure } of leaves(contract)) {
    const def = procedure["~orpc"];
    const meta = def.meta as Meta;
    const [, input] = await converter.convert(def.inputSchema, { strategy: "input" });
    const parts = (input as { properties?: Record<string, { properties?: Record<string, unknown>; required?: string[] }> }).properties ?? {};
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    const shape = { params: [] as string[], query: [] as string[], body: [] as string[] };
    for (const part of ["params", "query", "body"] as const) {
      for (const [k, v] of Object.entries(parts[part]?.properties ?? {}))
        if (k !== "org") {
          if (k in properties) throw new Error(`${def.route.operationId}: ${part}.${k} clashes with another input`);
          properties[k] = v;
          shape[part].push(k);
        }
      required.push(...(parts[part]?.required ?? []).filter((k) => k !== "org"));
    }
    out.push({
      path,
      shape,
      operationId: def.route.operationId!,
      method: def.route.method ?? "POST",
      summary: def.route.summary ?? def.route.operationId!,
      description: def.route.description,
      scope: meta.scope,
      actor: meta.actor,
      mcp: meta.mcp,
      inputSchema: { type: "object", properties, ...(required.length && { required }) },
    });
  }
  return out;
};

// tools/call: split flat MCP arguments back into params/query/body by the
// contract's own input shape, then call the procedure in process.
export const callInProcess = async (
  router: Parameters<typeof createRouterClient>[0],
  source: OrpcToolSource,
  args: Record<string, unknown>,
  org: string,
  caller: Caller,
) => {
  const { shape } = source;
  const client = createRouterClient(router, { context: { caller } }) as unknown as Record<string, unknown>;
  const fn = source.path.reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], client) as (i: unknown) => Promise<unknown>;
  const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => k in args).map((k) => [k, args[k]]));
  return fn({ params: { org, ...pick(shape.params) }, query: pick(shape.query), body: pick(shape.body), headers: {} });
};
