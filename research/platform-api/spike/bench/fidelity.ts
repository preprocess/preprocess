// Does each server accept exactly what its own OpenAPI says? Sends bodies the
// document allows (null for an optional field) or forbids (a slug the pattern
// rejects) and reports document vs server.

import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";

const key = { authorization: "Bearer pp_cases:read,cases:write", "content-type": "application/json" };
for (const stack of ["hono", "orpc", "effect"]) {
  const doc = JSON.parse(readFileSync(`${stack}/out/openapi.json`, "utf8"));
  const create = doc.components.schemas.CreateCase;
  const summary = doc.components.schemas.CaseSummary;
  const mf = new Miniflare({ modules: true, script: readFileSync(`dist/${stack}.worker.js`, "utf8"), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"] });
  const post = async (body: unknown) =>
    (await mf.dispatchFetch("http://api.local/v1/orgs/org_1/cases", { method: "POST", headers: key, body: JSON.stringify(body) })).status;
  console.log(`${stack}:
  doc: deployment allows null: ${JSON.stringify(create.properties.deployment).includes("null")}; server on deployment:null -> ${await post({ agent: "a", deployment: null })}
  doc: agent has pattern: ${"pattern" in create.properties.agent}; server on agent "Bad Slug" -> ${await post({ agent: "Bad Slug" })}
  doc: priority deprecated: ${JSON.stringify(create.properties.priority).includes("deprecated")}
  doc: files default []: ${JSON.stringify(create.properties.files).includes("default")}
  doc: request additionalProperties:false: ${create.additionalProperties === false}; server on unknown field -> ${await post({ agent: "a", extra: 1 })}
  doc: response CaseSummary additionalProperties:false: ${summary.additionalProperties === false}
  doc: 400 documented on createCase: ${Object.keys((Object.values(doc.paths) as any[]).find((p) => p.post?.operationId?.endsWith("createCase")).post.responses).includes("400")}
  operationId: ${(Object.values(doc.paths).find((p: any) => p.post?.operationId?.endsWith("createCase")) as any).post.operationId}`);
  await mf.dispose();
}
