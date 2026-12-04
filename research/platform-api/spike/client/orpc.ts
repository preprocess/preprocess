// SDK from the oRPC contract itself: OpenAPILink speaks the same REST the
// docs describe, so it needs no generated code, only the contract value.

import { createORPCClient } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { contract } from "../orpc/contract.ts";

export const make = (url: string, token: string, fetchImpl: typeof fetch = fetch) =>
  createORPCClient<ContractRouterClient<typeof contract>>(
    new OpenAPILink(contract, { url, headers: { authorization: `Bearer ${token}` }, fetch: (r, i) => fetchImpl(r, i) }),
  );

export const demo = async (c: ReturnType<typeof make>) => {
  const list = await c.cases.list({ params: { org: "org_1" }, query: { status: "queued" } });
  const created = await c.cases.create({ params: { org: "org_1" }, headers: { "idempotency-key": "k1" }, body: { agent: "invoice-triage" } });
  const one = await c.cases.get({ params: { org: "org_1", id: list.items[0]!.id } });
  return { listed: list.items.length, created: created.id, answers: one.answers.length };
};
