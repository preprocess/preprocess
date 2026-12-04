import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import CaseRuntime from "./CaseRuntime.ts";
import { deploymentCode } from "./deployment.ts";

/**
 * POST /cases/<id>/start {text}            start a case on the fake deployment
 * POST /cases/<id>/message {author, text}   a person's message into the thread
 * GET  /cases/<id>/transcript               the stored transcript
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const cases = yield* CaseRuntime;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, area, id, action] = new URL(request.url, "http://api").pathname.split("/");
        if (area !== "cases" || !id) return HttpServerResponse.text("not found", { status: 404 });
        const body = request.method === "POST" ? ((yield* request.json) as Record<string, string>) : {};
        const runtime = cases.getByName(id);
        switch (action) {
          case "start":
            return yield* HttpServerResponse.json(yield* runtime.start(deploymentCode(body.variant), body.text ?? ""));
          case "begin":
            return yield* HttpServerResponse.json(yield* runtime.begin(deploymentCode(body.variant), body.text ?? ""));
          case "status":
            return yield* HttpServerResponse.json(yield* runtime.status());
          case "message":
            return yield* HttpServerResponse.json(
              yield* runtime.message(body.author ?? "anon", body.text ?? "", body.requestId ?? crypto.randomUUID()),
            );
          case "crash":
            yield* runtime.crash().pipe(Effect.ignore);
            return yield* HttpServerResponse.json({ ok: true });
          case "transcript":
            return yield* HttpServerResponse.json(yield* runtime.transcript());
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }),
) {}
