// The API's answers on the app's origin. On a stage with APP_DOMAIN, Workers
// routes send /v1 and /api/auth to the API Worker without passing through the
// app (infra/src/stages.ts apiRoutesOnApp), so what the app used to add, the
// API sends itself, and the rest of each answer stays as it was.

import { describe, expect, it } from "vitest";

import { Client, followEmailLink, testEnv, unique } from "./helpers.ts";

const NOINDEX = "noindex, nofollow";

describe("the API on the app's origin", () => {
  it("marks every answer noindex, sign-in's redirect and cookie included", async () => {
    const email = `${unique("robots")}@example.test`;
    const client = new Client();
    const asked = await client.call("/api/auth/sign-in/magic-link", {
      body: { email, callbackURL: "/" },
    });
    expect(asked.status).toBe(200);
    expect(asked.headers.get("x-robots-tag")).toBe(NOINDEX);

    const verified = await followEmailLink(client, email);
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toBeTruthy();
    expect(verified.headers.getSetCookie().length).toBeGreaterThan(0);
    expect(verified.headers.get("x-robots-tag")).toBe(NOINDEX);

    const session = await client.call("/api/auth/get-session");
    expect(session.status).toBe(200);
    expect(session.headers.get("x-robots-tag")).toBe(NOINDEX);

    const signedOut = await client.call("/api/auth/sign-out", { body: {} });
    expect(signedOut.status).toBe(200);
    expect(signedOut.headers.get("x-robots-tag")).toBe(NOINDEX);
  });

  it("marks /v1 answers, errors included", async () => {
    const signedOut = await new Client().call("/v1/orgs/x/agents");
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get("x-robots-tag")).toBe(NOINDEX);

    const spec = await new Client().call("/v1/openapi.json");
    expect(spec.status).toBe(200);
    expect(spec.headers.get("x-robots-tag")).toBe(NOINDEX);
  });

  it("tells a caller who asks the address its rate limits key on", async () => {
    const address = "203.0.113.7";
    const asked = await new Client(testEnv(), {
      "cf-connecting-ip": address,
      "preprocess-debug": "client-address",
    }).call("/v1/orgs/x/agents");
    expect(asked.status).toBe(401);
    expect(asked.headers.get("preprocess-client-address")).toBe(address);

    const session = await new Client(testEnv(), {
      "cf-connecting-ip": address,
      "preprocess-debug": "client-address",
    }).call("/api/auth/get-session");
    expect(session.headers.get("preprocess-client-address")).toBe(address);

    const notAsked = await new Client(testEnv(), {
      "cf-connecting-ip": address,
    }).call("/v1/orgs/x/agents");
    expect(notAsked.headers.get("preprocess-client-address")).toBeNull();

    const noAddress = await new Client(testEnv(), {
      "preprocess-debug": "client-address",
    }).call("/api/auth/get-session");
    expect(noAddress.headers.get("preprocess-client-address")).toBe("none");
  });

  it("answers a CORS preflight as before, marked noindex", async () => {
    for (const [path, requested] of [
      ["/v1/orgs/x/agents", "content-type,authorization"],
      ["/api/auth/sign-in/social", "content-type"],
    ] as const) {
      const preflight = await new Client(testEnv(), {
        origin: "https://example.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": requested,
      }).call(path, { method: "OPTIONS" });
      expect(preflight.status).toBe(204);
      expect(Object.fromEntries(preflight.headers)).toMatchObject({
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,HEAD,PUT,POST,DELETE,PATCH",
        "access-control-allow-headers": requested,
        vary: "Access-Control-Request-Headers",
        "x-robots-tag": NOINDEX,
      });
    }
  });
});
