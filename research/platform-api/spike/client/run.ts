// Runs each SDK's three calls against the matching Worker in Miniflare.
// The oRPC, hey-api and openapi-fetch clients all target the oRPC Worker (the
// latter two are generated from its OpenAPI document); Effect's client targets
// the Effect Worker.

import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
import * as orpc from "./orpc.ts";
import * as heyapi from "./heyapi.ts";
import * as ofetch from "./ofetch.ts";
import * as effect from "./effect.ts";

const worker = (stack: string) =>
  new Miniflare({ modules: true, script: readFileSync(`dist/${stack}.worker.js`, "utf8"), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"] });
const via = (mf: Miniflare): typeof fetch => (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const body = request.body ? await request.arrayBuffer() : undefined;
  const res = await mf.dispatchFetch(request.url, { method: request.method, headers: request.headers as never, body });
  return new Response(await res.arrayBuffer(), { status: res.status, headers: res.headers });
}) as typeof fetch;

const token = "pp_cases:read,cases:write";
const base = "http://api.local/v1";
const effectBase = "http://api.local"; // the Effect Api carries its own /v1 prefix
const orpcWorker = worker("orpc");
const effectWorker = worker("effect");
for (const [name, mod, mf] of [["orpc", orpc, orpcWorker], ["heyapi", heyapi, orpcWorker], ["openapi-fetch", ofetch, orpcWorker], ["effect", effect, effectWorker]] as const) {
  const url = name === "effect" ? effectBase : base;
  try {
    console.log(name.padEnd(14), JSON.stringify(await (mod.demo as (c: unknown) => Promise<unknown>)(mod.make(url, token, via(mf)))));
  } catch (e) {
    console.log(name.padEnd(14), "FAILED", (e as Error).message);
  }
}
await orpcWorker.dispose();
await effectWorker.dispose();
