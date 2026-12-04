import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/**
 * NOT RUN (typechecked only): how packages/models routing would look as an
 * AI.Model. Baseten serves OpenAI Chat Completions, which
 * @effect/ai-openai-compat speaks (POST /chat/completions); Alchemy's own
 * AIOpenAI.Model uses @effect/ai-openai, which posts to /responses.
 *
 * The LanguageModel Layer is built when an instance opens Pi, so it can read
 * the case's organization endpoint from storage, the way CaseTools reads the
 * manifest. Model names are fixed at compile time; an org's own endpoint is
 * a per-case override of one of them.
 */
export class Kimi extends AI.Model<Kimi>()("kimi-k3.1-pro") {}

interface Endpoint {
  readonly url: string;
  readonly model: string;
  readonly key: string;
}

export const KimiLive = Layer.unwrap(
  Effect.gen(function* () {
    // Read where the object is constructed, so the deploy binds the secret.
    const basetenKey = yield* Config.Redacted("BASETEN_API_KEY");
    const state = yield* Cloudflare.DurableObjectState;
    const languageModel = Layer.unwrap(
      // Runs when the instance opens Pi: the runtime context exists here.
      Effect.gen(function* () {
        const endpoint = yield* state.storage
          .get<Endpoint>("endpoint:kimi-k3.1-pro")
          .pipe(Effect.orElseSucceed(() => undefined));
        return OpenAiLanguageModel.layer({ model: endpoint?.model ?? "moonshotai/Kimi-K3.1-Pro" }).pipe(
          Layer.provide(
            OpenAiClient.layer({
              apiKey: endpoint ? Redacted.make(endpoint.key) : basetenKey,
              apiUrl: endpoint?.url ?? "https://inference.baseten.co/v1",
            }),
          ),
          Layer.provide(FetchHttpClient.layer),
        );
      }),
    );
    // The model's real limits (R3); Alchemy's defaults are 128,000 and 8,192.
    return Kimi.layer(languageModel, { contextWindow: 262_144, maxTokens: 65_536 });
  }),
);
