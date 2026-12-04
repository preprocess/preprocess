import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";

// Scratch spike for PRE-258: never deployed. `alchemy dev` runs the Worker and
// the CaseRuntime Durable Object in local workerd with local state.
export default Alchemy.Stack(
  "PreprocessAlchemyAiSpike",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);
