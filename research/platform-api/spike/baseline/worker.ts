// Floor for the timings: the same stub behaviour with hand-written routing
// and no schema validation at all.

import * as stub from "../shared/stub.ts";

const json = (body: unknown, status = 200) => Response.json(body, { status });

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const caller = stub.callerFrom(request.headers.get("authorization"));
    if (!caller) return json({ error: { code: "unauthorized", message: "Sign in first." } }, 401);
    const m = url.pathname.match(/^\/v1\/orgs\/[^/]+(\/.*)$/);
    const rest = m?.[1] ?? "";
    const check = (op: stub.OperationId) => stub.deny(caller, op);
    const route = `${request.method} ${rest.replace(/\/(case|run|suite|appr|dep)[^/]*/g, "/:x")}`;
    let op: stub.OperationId | undefined;
    if (request.method === "GET" && rest === "/cases") op = "listCases";
    else if (request.method === "POST" && rest === "/cases") op = "createCase";
    else if (request.method === "GET" && /^\/cases\/[^/]+$/.test(rest)) op = "getCase";
    else if (request.method === "PATCH" && /^\/cases\/[^/]+\/answers$/.test(rest)) op = "editAnswers";
    if (!op) return new Response("Not Found " + route, { status: 404 });
    const no = check(op);
    if (no) return json({ error: { code: "forbidden", message: no } }, 403);
    switch (op) {
      case "listCases": return json(stub.listCases({ limit: Number(url.searchParams.get("limit") ?? 50) }));
      case "getCase": return json(stub.getCase(rest.split("/")[2]!));
      case "createCase": return json(stub.createCase((await request.json()) as { agent: string }), 202);
      default: return json(stub.editAnswers((await request.json()) as { changes: { path: string }[] }));
    }
  },
};
