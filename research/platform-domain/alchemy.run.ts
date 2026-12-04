import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { CaseObject as CaseObjectClass } from "./baseline/worker.ts";
import { CasesDatabase } from "./server/CasesDatabase.ts";
import PlatformWorker from "./server/Worker.ts";

/** The hand-rolled comparison, in the same local runtime and against the same cases table. */
const CaseObject = Cloudflare.DurableObject<CaseObjectClass>("CaseObject", { className: "CaseObject" });
const BaselineWorker = Cloudflare.Worker("BaselineWorker", {
  main: "./baseline/worker.ts",
  env: { CasesDatabase, CaseObject },
});

export default Alchemy.Stack(
  "PlatformDomain",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const worker = yield* PlatformWorker;
    const baseline = yield* BaselineWorker;
    return { url: worker.url.as<string>(), baseline: baseline.url.as<string>() };
  }),
);
