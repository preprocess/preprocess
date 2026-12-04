// A CLI derived from the oRPC contract: every procedure is a command named by
// its path (`cases list`), its flags come from the contract's input schema, and
// it calls the API over HTTP with the contract's own client, so the server's
// checks apply. Help text comes from the route summaries.
//
//   PREPROCESS_API_URL=... PREPROCESS_TOKEN=... node cli/main.ts cases list --status queued

import { parseArgs } from "node:util";
import { createORPCClient } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { contract } from "../orpc/contract.ts";
import { sourcesFromOrpc } from "../mcp/from-orpc.ts";

const url = process.env.PREPROCESS_API_URL ?? "https://api.preprocess.com/v1";
const org = process.env.PREPROCESS_ORG ?? "org_1";
const client = createORPCClient(new OpenAPILink(contract, { url, headers: { authorization: `Bearer ${process.env.PREPROCESS_TOKEN ?? ""}` } })) as Record<string, any>;
const sources = await sourcesFromOrpc(contract);
const [group, name, ...rest] = process.argv.slice(2);
const source = sources.find((s) => s.path[0] === group && s.path[1] === name);
if (!source) {
  console.log(sources.map((s) => `  ${s.path.join(" ").padEnd(22)} ${s.summary}`).join("\n"));
  process.exit(group ? 1 : 0);
}
const properties = (source.inputSchema as { properties: Record<string, { type?: string }> }).properties;
const { values } = parseArgs({ args: rest, options: Object.fromEntries(Object.keys(properties).map((k) => [k, { type: "string" }])) });
const typed = Object.fromEntries(Object.entries(values).map(([k, v]) => {
  const type = properties[k]?.type;
  return [k, type === "integer" || type === "number" ? Number(v) : type === "array" || type === "object" ? JSON.parse(v as string) : v];
}));
const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => k in typed).map((k) => [k, typed[k]]));
const fn = source.path.reduce((o, k) => o[k], client) as (i: unknown) => Promise<unknown>;
try {
  console.log(JSON.stringify(await fn({ params: { org, ...pick(source.shape.params) }, query: pick(source.shape.query), body: pick(source.shape.body), headers: {} }), null, 2));
} catch (e) {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
}
