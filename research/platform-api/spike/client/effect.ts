// SDK from the Effect HttpApi value, wrapped in Promises for callers who
// don't use Effect.

import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { Api } from "../effect/contract.ts";

export const make = (baseUrl: string, token: string, fetchImpl: typeof fetch = fetch) => {
  const client = HttpApiClient.make(Api, {
    baseUrl,
    transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(FetchHttpClient.Fetch, fetchImpl));
  const run = <A>(f: (c: Effect.Success<typeof client>) => Effect.Effect<A, unknown>) =>
    Effect.runPromise(Effect.flatMap(client, f));
  return {
    listCases: (org: string, query: { status?: "queued" }) => run((c) => c.cases.listCases({ params: { org }, query })),
    createCase: (org: string, key: string, payload: { agent: string }) =>
      run((c) => c.cases.createCase({ params: { org }, headers: { "idempotency-key": key }, payload: { files: [], ...payload } })),
    getCase: (org: string, id: string) => run((c) => c.cases.getCase({ params: { org, id } })),
  };
};

export const demo = async (c: ReturnType<typeof make>) => {
  const list = await c.listCases("org_1", { status: "queued" });
  const created = await c.createCase("org_1", "k1", { agent: "invoice-triage" });
  const one = await c.getCase("org_1", list.items[0]!.id);
  return { listed: list.items.length, created: created.id, answers: one.answers.length };
};
