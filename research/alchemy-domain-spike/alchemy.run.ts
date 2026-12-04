import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import CasesWorker from "./src/Worker.ts";

export default Alchemy.Stack(
  "DomainSpike",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers(),
    ),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const cases = yield* CasesWorker;
    return { url: cases.url.as<string>() };
  }),
);
