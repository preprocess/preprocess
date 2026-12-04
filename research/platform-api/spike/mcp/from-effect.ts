// MCP from the Effect HttpApi value: HttpApi.reflect walks every endpoint with
// its typed annotations (Scope, PersonOnly, Mcp); input schemas come from the
// OpenAPI document the same Api produces. effect/ai has no HttpApi bridge, so
// this walk is the code we'd own.

import { Context, Option } from "effect";
import { HttpApi, OpenApi } from "effect/http-api";
import { Api, Mcp, PersonOnly, Scope } from "../effect/contract.ts";
import type { ToolSource } from "./core.ts";

type Operation = { parameters?: { name: string; in: string; required?: boolean; schema: unknown }[]; requestBody?: { content: Record<string, { schema: { $ref?: string } }> } };

export const sourcesFromEffect = (): ToolSource[] => {
  const doc = OpenApi.fromApi(Api) as unknown as { paths: Record<string, Record<string, Operation & { operationId: string }>>; components: { schemas: Record<string, { properties?: Record<string, unknown>; required?: string[] }> } };
  const operations = new Map(Object.values(doc.paths).flatMap((p) => Object.values(p)).map((op) => [op.operationId, op]));
  const out: ToolSource[] = [];
  HttpApi.reflect(Api, {
    onGroup: () => {},
    onEndpoint: ({ group, endpoint, mergedAnnotations }) => {
      const annotations = mergedAnnotations as Context.Context<unknown>;
      const op = operations.get(`${group.identifier}.${endpoint.identifier}`)!;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const p of op.parameters ?? [])
        if (p.in !== "header" && p.name !== "org") {
          properties[p.name] = p.schema;
          if (p.required) required.push(p.name);
        }
      const ref = op.requestBody && Object.values(op.requestBody.content)[0]?.schema.$ref;
      const body = ref ? doc.components.schemas[ref.split("/").pop()!] : undefined;
      Object.assign(properties, body?.properties);
      required.push(...(body?.required ?? []));
      out.push({
        operationId: endpoint.identifier,
        method: endpoint.method,
        summary: Option.getOrElse(Context.getOption(annotations, OpenApi.Summary), () => endpoint.identifier),
        scope: Context.get(annotations, Scope),
        actor: Option.getOrUndefined(Context.getOption(annotations, PersonOnly)) ? "person" : undefined,
        mcp: Option.getOrElse(Context.getOption(annotations, Mcp), () => ({})),
        inputSchema: { type: "object", properties, ...(required.length && { required }) },
      });
    },
  });
  return out;
};
