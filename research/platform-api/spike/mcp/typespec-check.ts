// The OpenAPI-derived MCP path run on TypeSpec's document.
import { readFileSync } from "node:fs";
import { buildTools, toolsFor } from "./core.ts";
import { sourcesFromOpenApi } from "./from-openapi.ts";
import { callerFrom } from "../shared/stub.ts";

const doc = JSON.parse(readFileSync(new URL("../typespec/out/openapi.json", import.meta.url), "utf8"));
const tools = buildTools(sourcesFromOpenApi(doc));
console.log(`typespec: ${tools.length} tools; key sees ${toolsFor(tools, callerFrom("Bearer pp_cases:read,cases:write")!).map((t) => t.name).join(", ")}`);
console.log("  " + tools.map((t) => `${t.name} ro=${t.annotations.readOnlyHint} destr=${t.annotations.destructiveHint} idem=${t.annotations.idempotentHint}`).join("\n  "));
