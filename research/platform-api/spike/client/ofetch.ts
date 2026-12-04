// SDK as openapi-fetch over types from openapi-typescript: no generated
// runtime, only a .d.ts.

import createClient from "openapi-fetch";
import type { paths } from "./openapi-types.d.ts";

export const make = (baseUrl: string, token: string, fetchImpl: typeof fetch = fetch) =>
  createClient<paths>({ baseUrl, headers: { authorization: `Bearer ${token}` }, fetch: (r) => fetchImpl(r) });

export const demo = async (c: ReturnType<typeof make>) => {
  const list = await c.GET("/orgs/{org}/cases", { params: { path: { org: "org_1" }, query: { status: "queued" } } });
  if (!list.data) throw new Error(JSON.stringify(list.error));
  const created = await c.POST("/orgs/{org}/cases", { params: { path: { org: "org_1" }, header: { "idempotency-key": "k1" } }, body: { agent: "invoice-triage" } });
  if (!created.data) throw new Error(JSON.stringify(created.error));
  const one = await c.GET("/orgs/{org}/cases/{id}", { params: { path: { org: "org_1", id: list.data.items[0]!.id } } });
  if (!one.data) throw new Error(JSON.stringify(one.error));
  return { listed: list.data.items.length, created: created.data.id, answers: one.data.answers.length };
};
