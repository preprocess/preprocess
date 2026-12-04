// Writes <stack>/out/mcp-tools.json for the OpenAPI-derived and the
// contract-derived MCP tool lists, and checks the rules SAMPLE.md sets.

import { readFileSync, writeFileSync } from "node:fs";
import { buildTools, toolsFor } from "./core.ts";
import { sourcesFromOpenApi } from "./from-openapi.ts";
import { callInProcess, sourcesFromOrpc } from "./from-orpc.ts";
import { sourcesFromEffect } from "./from-effect.ts";
import { contract } from "../orpc/contract.ts";
import { router } from "../orpc/worker.ts";
import { callerFrom } from "../shared/stub.ts";

const key = callerFrom("Bearer pp_cases:read,cases:write")!;
const person = callerFrom("Bearer user_1")!;
const summarize = (tools: ReturnType<typeof buildTools>) =>
  tools.map((t) => `${t.name} ro=${t.annotations.readOnlyHint} destr=${t.annotations.destructiveHint} idem=${t.annotations.idempotentHint}`);

const write = (stack: string, tools: ReturnType<typeof buildTools>) => {
  const filtered = toolsFor(tools, key);
  writeFileSync(new URL(`../${stack}/out/mcp-tools.json`, import.meta.url),
    JSON.stringify({ all: tools, forKey_cases_read_write: filtered.map((t) => t.name) }, null, 2) + "\n");
  if (tools.some((t) => t.name === "approve_approval")) throw new Error(`${stack}: approval exposed`);
  console.log(`${stack}: ${tools.length} tools; key(cases:read,cases:write) sees ${filtered.length}: ${filtered.map((t) => t.name).join(", ")}`);
  console.log("  " + summarize(tools).join("\n  "));
};

const honoDoc = JSON.parse(readFileSync(new URL("../hono/out/openapi.json", import.meta.url), "utf8"));
write("hono", buildTools(sourcesFromOpenApi(honoDoc)));

const orpcSources = await sourcesFromOrpc(contract);
const orpcTools = buildTools(orpcSources);
write("orpc", orpcTools);

// Same tool list both ways? (names + annotations + input property names)
const sig = (tools: ReturnType<typeof buildTools>) =>
  JSON.stringify(tools.map((t) => [t.name, t.annotations, Object.keys((t.inputSchema as { properties: object }).properties).sort()]).sort());
console.log("hono(OpenAPI) and orpc(contract) tool lists identical:", sig(buildTools(sourcesFromOpenApi(honoDoc))) === sig(orpcTools));

const effectTools = buildTools(sourcesFromEffect());
write("effect", effectTools);
console.log("effect(HttpApi.reflect) and orpc(contract) tool names+annotations identical:",
  JSON.stringify(effectTools.map((t) => [t.name, t.annotations]).sort()) === JSON.stringify(orpcTools.map((t) => [t.name, t.annotations]).sort()));
console.log("effect vs orpc input property names identical:", sig(effectTools) === sig(orpcTools));

// In-process calls through the real router and middleware.
const src = (id: string) => orpcSources.find((s) => s.operationId === id)!;
const created = await callInProcess(router, src("createCase"), { agent: "invoice-triage", text: "hi" }, "org_1", key);
console.log("create_case as key ->", JSON.stringify(created));
try {
  await callInProcess(router, src("deleteCase"), { id: "case_1" }, "org_1", key);
} catch (e) {
  console.log("delete_case as key without cases:delete ->", (e as Error).message);
}
try {
  await callInProcess(router, src("approveApproval"), { id: "case_1", approval: "appr_1" }, "org_1", key);
} catch (e) {
  console.log("approve via in-process call as key ->", (e as Error).message);
}
const approved = await callInProcess(router, src("approveApproval"), { id: "case_1", approval: "appr_1" }, "org_1", person);
console.log("approve as person token (not exposed as a tool, but callable by a bearer) ->", JSON.stringify(approved));
console.log("tools/list for a person:", toolsFor(orpcTools, person).length);
