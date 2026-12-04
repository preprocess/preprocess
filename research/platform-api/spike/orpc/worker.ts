import { implement, ORPCError, ValidationError } from "@orpc/server";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { contract } from "./contract.ts";
import { document } from "./openapi.ts";
import * as stub from "../shared/stub.ts";

const os = implement(contract).$context<{ caller: stub.Caller }>();

// One middleware enforces scope and actor from the contract's own meta, so
// a new operation cannot forget its check.
const authorized = os.middleware(async ({ context, procedure, next }) => {
  const op = procedure["~orpc"].route.operationId as stub.OperationId;
  const no = stub.deny(context.caller, op);
  if (no) throw new ORPCError("FORBIDDEN", { status: 403, message: no });
  return next();
});
const pub = os.use(authorized);

export const router = pub.router({
  cases: {
    list: pub.cases.list.handler(({ input }) => stub.listCases(input.query)),
    get: pub.cases.get.handler(({ input }) => stub.getCase(input.params.id)),
    create: pub.cases.create.handler(({ input }) => stub.createCase(input.body)),
    editAnswers: pub.cases.editAnswers.handler(({ input }) => stub.editAnswers(input.body)),
    approve: pub.cases.approve.handler(({ input }) => stub.approve(input.params.approval)),
    cancel: pub.cases.cancel.handler(({ input }) => stub.cancelCase(input.params.id)),
    delete: pub.cases.delete.handler(() => undefined),
  },
  evals: {
    run: pub.evals.run.handler(({ input }) => stub.runEvalSuite(input.params.suite)),
    getRun: pub.evals.getRun.handler(({ input }) => stub.getEvalRun(input.params.run)),
  },
  deployments: {
    promote: pub.deployments.promote.handler(({ input }) => stub.promote(input.params.agent, input.params.deployment)),
  },
});

const handler = new OpenAPIHandler(router, {
  customErrorResponseBodyEncoder: (error) => ({
    error: error.cause instanceof ValidationError
      ? { code: "invalid_request", message: error.cause.issues.map((i) => `${(i.path ?? []).slice(1).map((p) => (typeof p === "object" ? p.key : p)).join(".") || "body"}: ${i.message}`).join("; ") }
      : { code: error.code.toLowerCase(), message: error.message },
  }),
});

let doc: unknown;
export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/v1/openapi.json") return Response.json((doc ??= await document()));
    const caller = stub.callerFrom(request.headers.get("authorization"));
    if (!caller) return Response.json({ error: { code: "unauthorized", message: "Sign in first." } }, { status: 401 });
    const { matched, response } = await handler.handle(request, { prefix: "/v1", context: { caller } });
    return matched ? response : new Response("Not Found", { status: 404 });
  },
};
