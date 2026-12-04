import { Context, Effect, Layer } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder, HttpApiError, OpenApi } from "effect/http-api";
import { Api, Forbidden } from "./contract.ts";
import * as stub from "../shared/stub.ts";

// The caller comes from the request; each handler checks its operation.
const guard = (op: stub.OperationId): Effect.Effect<void, typeof Forbidden.Type, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const caller = stub.callerFrom(request.headers["authorization"]);
    const no = caller ? stub.deny(caller, op) : "Sign in first.";
    if (no) return yield* Effect.fail({ error: { code: "forbidden" as const, message: no } });
  });

const CasesLive = HttpApiBuilder.group(Api, "cases", (h) =>
  h
    .handle("listCases", ({ query }) => guard("listCases").pipe(Effect.as(stub.listCases(query))))
    .handle("getCase", ({ params }) => guard("getCase").pipe(Effect.as(stub.getCase(params.id))))
    .handle("createCase", ({ payload }) => guard("createCase").pipe(Effect.map(() => stub.createCase(payload))))
    .handle("editAnswers", ({ payload }) => guard("editAnswers").pipe(Effect.as(stub.editAnswers(payload))))
    .handle("approveApproval", ({ params }) => guard("approveApproval").pipe(Effect.as(stub.approve(params.approval))))
    .handle("cancelCase", ({ params }) => guard("cancelCase").pipe(Effect.as(stub.cancelCase(params.id))))
    .handle("deleteCase", () => guard("deleteCase")),
);
const EvalsLive = HttpApiBuilder.group(Api, "evals", (h) =>
  h
    .handle("runEvalSuite", ({ params }) => guard("runEvalSuite").pipe(Effect.as(stub.runEvalSuite(params.suite))))
    .handle("getEvalRun", ({ params }) => guard("getEvalRun").pipe(Effect.as(stub.getEvalRun(params.run)))),
);
const DeploymentsLive = HttpApiBuilder.group(Api, "deployments", (h) =>
  h.handle("promoteDeployment", ({ params }) =>
    guard("promoteDeployment").pipe(Effect.as(stub.promote(params.agent, params.deployment)))),
);

const OpenApiRoute = HttpRouter.add("GET", "/v1/openapi.json", Effect.sync(() => HttpServerResponse.jsonUnsafe(OpenApi.fromApi(Api))));

// HttpApi answers a request that fails decoding with an empty 400
// (HttpApiError.ts:723); this gives it our error body instead.
const InvalidRequestBody = HttpRouter.middleware(
  (app) =>
    Effect.catchDefect(app, (defect) =>
      HttpApiError.HttpApiSchemaError.is(defect) && defect.kind !== "Body" && defect.kind !== "ResponseHeaders"
        ? Effect.succeed(HttpServerResponse.jsonUnsafe({ error: { code: "invalid_request", message: defect.cause.message } }, { status: 400 }))
        : Effect.die(defect)),
  { global: true },
);

const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([CasesLive, EvalsLive, DeploymentsLive]),
  Layer.merge(OpenApiRoute),
  Layer.provide(InvalidRequestBody),
  Layer.provide(HttpServer.layerServices),
);

const app = HttpRouter.toWebHandler(ApiLive, { disableLogger: true });

export default { fetch: (request: Request) => app.handler(request, Context.empty() as never) };
