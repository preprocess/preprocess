// SDK generated from the OpenAPI document by @hey-api/openapi-ts.

import { createClient } from "./heyapi-gen/client/index.ts";
import { createCase, getCase, listCases } from "./heyapi-gen/sdk.gen.ts";

export const make = (baseUrl: string, token: string, fetchImpl: typeof fetch = fetch) =>
  createClient({ baseUrl, headers: { authorization: `Bearer ${token}` }, fetch: fetchImpl });

export const demo = async (client: ReturnType<typeof make>) => {
  const { data: list } = await listCases({ client, path: { org: "org_1" }, query: { status: "queued" }, throwOnError: true });
  const { data: created } = await createCase({ client, path: { org: "org_1" }, headers: { "idempotency-key": "k1" }, body: { agent: "invoice-triage" }, throwOnError: true });
  const { data: one } = await getCase({ client, path: { org: "org_1", id: list.items[0]!.id }, throwOnError: true });
  return { listed: list.items.length, created: created.id, answers: one.answers.length };
};
