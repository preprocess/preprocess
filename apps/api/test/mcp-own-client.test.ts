// The organization's own OAuth client (PRE-171), for authorization servers
// that don't register clients: its secret is encrypted, never returned or
// logged, and sent to the token endpoint the way the server's metadata asks.
// The fake authorization servers are in fake-mcp.ts.

import { env } from "cloudflare:workers";
import { readAuditEvents } from "@preprocess/db/audit";
import { orgId, withOrg, type OrgId } from "@preprocess/db/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { NO_REGISTRATION } from "../src/mcp.ts";
import { OWN_CLIENT } from "./fake-mcp.ts";
import { Client, createOrganization, signUp, testEnv } from "./helpers.ts";

type Who = { org: OrgId; client: Client };
type Server = {
  slug: string;
  auth: string;
  oauthClient: { clientId: string; secretSet: boolean } | null;
  connection: { status: string } | null;
};

let who: Who;
const logged: unknown[][] = [];

beforeAll(async () => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level].bind(console);
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
      original(...args);
    });
  }
  const { client } = await signUp("Own Client Co");
  const org = orgId(await createOrganization(client, "Own Client Co"));
  const created = await client.call<{ key: string }>(
    "/api/auth/api-key/create",
    { body: { name: "deploy", organizationId: org } },
  );
  who = {
    org,
    client: new Client(testEnv(), {
      authorization: `Bearer ${created.body.key}`,
    }),
  };
});

afterAll(() => vi.restoreAllMocks());

const call = <T = unknown>(method: string, path: string, body?: unknown) =>
  who.client.call<T>(path.replace("{org}", who.org), {
    method,
    ...(body !== undefined && { body }),
  });

const server = async (slug: string) =>
  (await call<Server[]>("GET", "/v1/orgs/{org}/mcp-servers")).body.find(
    (s) => s.slug === slug,
  )!;

// Starts the sign-in, lets the fake approve it, and follows the callback.
const signIn = async (slug: string) => {
  const started = await call<{ authorizationUrl: string }>(
    "POST",
    `/v1/orgs/{org}/mcp-servers/${slug}/connect`,
  );
  expect(started.status).toBe(200);
  const authorize = new URL(started.body.authorizationUrl);
  const consent = await fetch(authorize, { redirect: "manual" });
  const back = new URL(consent.headers.get("location")!);
  const finished = await new Client(testEnv()).call(
    back.pathname + back.search,
  );
  return { authorize, landed: new URL(finished.headers.get("location")!) };
};

// How the last token request authenticated, as the fake saw it.
const lastTokenRequest = async () =>
  (
    await (
      await fetch("https://post.test/test/token-requests")
    ).json<Array<{ origin: string; ok: boolean }>>()
  ).at(-1);

const OWN = { clientId: OWN_CLIENT.id, clientSecret: OWN_CLIENT.secret };

describe("the organization's own OAuth client", () => {
  it("says to add a client when the authorization server doesn't register them", async () => {
    await call("PUT", "/v1/orgs/{org}/mcp-servers/slackish", {
      url: "https://post.test/mcp",
    });
    const refused = await call<{ error: string }>(
      "POST",
      "/v1/orgs/{org}/mcp-servers/slackish/connect",
    );
    expect(refused.status).toBe(502);
    expect(refused.body.error).toBe(NO_REGISTRATION);
  });

  it("saves the client and shows its ID and that a secret is set, never the secret", async () => {
    const saved = await call("PUT", "/v1/orgs/{org}/mcp-servers/slackish", {
      url: "https://post.test/mcp",
      auth: "oauth",
      oauthClient: OWN,
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(OWN_CLIENT.secret);
    const listed = await server("slackish");
    expect(listed).toMatchObject({
      auth: "oauth",
      oauthClient: { clientId: OWN_CLIENT.id, secretSet: true },
    });
    expect(JSON.stringify(listed)).not.toContain(OWN_CLIENT.secret);
  });

  it("signs in with client_secret_post when the metadata asks for it", async () => {
    const { authorize, landed } = await signIn("slackish");
    expect(authorize.searchParams.get("client_id")).toBe(OWN_CLIENT.id);
    expect(landed.searchParams.get("connected")).toBe("slackish");
    expect(await lastTokenRequest()).toEqual({
      origin: "https://post.test",
      ok: true,
    });
    const tools = await call<Array<{ name: string }>>(
      "GET",
      "/v1/orgs/{org}/mcp-servers/slackish/tools",
    );
    expect(tools.body.map((t) => t.name)).toEqual(["search_contacts"]);
  });

  it("refreshes with the secret", async () => {
    const refreshed = await call(
      "POST",
      "/v1/orgs/{org}/mcp-servers/slackish/connection/refresh",
    );
    expect(refreshed.status).toBe(204);
    expect(await lastTokenRequest()).toEqual({
      origin: "https://post.test",
      ok: true,
    });
  });

  it("signs in with client_secret_basic, form-encoding the ID and secret", async () => {
    await call("PUT", "/v1/orgs/{org}/mcp-servers/basic", {
      url: "https://basic.test/mcp",
      auth: "oauth",
      oauthClient: OWN,
    });
    const { landed } = await signIn("basic");
    expect(landed.searchParams.get("connected")).toBe("basic");
    expect(await lastTokenRequest()).toEqual({
      origin: "https://basic.test",
      ok: true,
    });
  });

  it("keeps the secret when the same client is saved without one", async () => {
    await call("PUT", "/v1/orgs/{org}/mcp-servers/basic", {
      url: "https://basic.test/mcp",
      auth: "oauth",
      oauthClient: { clientId: OWN_CLIENT.id },
    });
    expect((await server("basic")).oauthClient).toEqual({
      clientId: OWN_CLIENT.id,
      secretSet: true,
    });
  });

  it("is refused by the token endpoint with the wrong secret", async () => {
    await call("PUT", "/v1/orgs/{org}/mcp-servers/basic", {
      url: "https://basic.test/mcp",
      auth: "oauth",
      oauthClient: { clientId: OWN_CLIENT.id, clientSecret: "wrong" },
    });
    expect((await server("basic")).connection).toBeNull();
    const { landed } = await signIn("basic");
    expect(landed.searchParams.get("connect_error")).toBe("refused");
  });

  it("uses the organization's client even where registration is open", async () => {
    await call("PUT", "/v1/orgs/{org}/mcp-servers/crm", {
      url: "https://crm.test/mcp",
      auth: "oauth",
      oauthClient: { clientId: "crm-own" },
    });
    const started = await call<{ authorizationUrl: string }>(
      "POST",
      "/v1/orgs/{org}/mcp-servers/crm/connect",
    );
    expect(
      new URL(started.body.authorizationUrl).searchParams.get("client_id"),
    ).toBe("crm-own");
    expect((await server("crm")).oauthClient).toEqual({
      clientId: "crm-own",
      secretSet: false,
    });
  });

  it("drops the client with a new URL, and removes it on null", async () => {
    await call("PUT", "/v1/orgs/{org}/mcp-servers/crm", {
      url: "https://crm.test/mcp?v=2",
    });
    expect((await server("crm")).oauthClient).toBeNull();
    await call("PUT", "/v1/orgs/{org}/mcp-servers/slackish", {
      url: "https://post.test/mcp",
      auth: "oauth",
      oauthClient: null,
    });
    expect((await server("slackish")).oauthClient).toBeNull();
  });

  it("takes a client only with auth oauth", async () => {
    const refused = await call("PUT", "/v1/orgs/{org}/mcp-servers/other", {
      url: "https://crm.test/mcp",
      oauthClient: OWN,
    });
    expect(refused.status).toBe(400);
  });

  it("never audits or logs the secret", async () => {
    const events = await withOrg(env, who.org, (tx) =>
      readAuditEvents(tx, who.org),
    );
    expect(JSON.stringify(events)).toContain(OWN_CLIENT.id);
    expect(JSON.stringify(events)).not.toContain(OWN_CLIENT.secret);
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain(OWN_CLIENT.secret);
  });
});
