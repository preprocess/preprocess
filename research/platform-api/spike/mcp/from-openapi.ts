// MCP from an OpenAPI document (what apps/api/src/mcp-server.ts does today,
// with the side table replaced by x-scope / x-actor / x-mcp extensions).
// Works for any stack that can write those extensions into its document.

import type { McpHint, ToolSource } from "./core.ts";

type Schema = Record<string, unknown>;
type Op = {
  operationId?: string; summary?: string; description?: string;
  parameters?: { name: string; in: string; required?: boolean; description?: string; schema?: Schema }[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  "x-scope"?: string; "x-actor"?: "person"; "x-mcp"?: McpHint;
};
type Doc = { paths: Record<string, Record<string, Op>>; components?: { schemas?: Record<string, Schema> } };

const inline = (schema: unknown, doc: Doc, seen: string[] = []): unknown => {
  if (Array.isArray(schema)) return schema.map((s) => inline(s, doc, seen));
  if (!schema || typeof schema !== "object") return schema;
  const ref = (schema as { $ref?: string }).$ref;
  if (ref?.startsWith("#/components/schemas/")) {
    const name = ref.slice(21);
    if (seen.includes(name)) return {};
    return inline(doc.components?.schemas?.[name] ?? {}, doc, [...seen, name]);
  }
  return Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, inline(v, doc, seen)]));
};

export const sourcesFromOpenApi = (doc: Doc, meta?: (op: Op) => Pick<ToolSource, "scope" | "actor" | "mcp">): ToolSource[] =>
  Object.values(doc.paths).flatMap((item) =>
    Object.entries(item).map(([method, op]) => {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const p of op.parameters ?? []) {
        if (p.name === "org" || p.in === "cookie" || p.in === "header") continue;
        properties[p.name] = inline({ ...p.schema, ...(p.description && { description: p.description }) }, doc);
        if (p.required || p.in === "path") required.push(p.name);
      }
      const body = inline(op.requestBody?.content?.["application/json"]?.schema, doc) as
        | { properties?: Record<string, unknown>; required?: string[] } | undefined;
      Object.assign(properties, body?.properties);
      required.push(...(body?.required ?? []));
      const m = meta ? meta(op) : { scope: op["x-scope"] ?? "", actor: op["x-actor"], mcp: op["x-mcp"] ?? {} };
      return {
        operationId: op.operationId ?? method,
        method,
        summary: op.summary ?? op.operationId ?? method,
        description: op.description,
        ...m,
        inputSchema: { type: "object", properties, ...(required.length && { required: [...new Set(required)] }) },
      };
    }),
  );
