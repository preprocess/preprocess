import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Cases, CasesHandlers } from "./Cases.model.ts";
import { CasesApi } from "./CasesApi.api.ts";
import { SessionLive } from "./SessionLive.ts";

/** The Cases model on Durable Objects: one object per case, per org list, per agent list, per case history. */
const CasesLive = SessionLive.pipe(
  Layer.provideMerge(Cases.layer(CasesHandlers)),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default class CasesWorker extends Cloudflare.Worker<CasesWorker>()(
  "CasesWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* CasesApi;
    return { fetch: api.fetch };
  }).pipe(Effect.provide(CasesLive)),
) {}
