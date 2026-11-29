// Discovery that keeps paths (PRE-172): protected resource metadata at the
// path-aware well-known URI, authorization server metadata by RFC 8414 path
// insertion with the OpenID Connect fallbacks, and each listed authorization
// server tried in turn. The fake identity provider is in fake-mcp.ts.

import { orgId, type OrgId } from "@preprocess/db/client";
import { beforeAll, describe, expect, it } from "vitest";

import { authorizationServerMetadata, resourceMetadata } from "../src/mcp.ts";
import { Client, createOrganization, signUp, testEnv } from "./helpers.ts";

type Who = { org: OrgId; client: Client };

let who: Who;

beforeAll(async () => {
  const { client } = await signUp("Realm Co");
  const org = orgId(await createOrganization(client, "Realm Co"));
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

const call = <T = unknown>(method: string, path: string, body?: unknown) =>
  who.client.call<T>(path.replace("{org}", who.org), {
    method,
    ...(body !== undefined && { body }),
  });

describe("authorization server metadata", () => {
  it("inserts the well-known suffix before an issuer's path", async () => {
    const metadata = await authorizationServerMetadata(
      "https://realm.test/realms/inserted",
    );
    expect(metadata?.token_endpoint).toBe(
      "https://realm.test/realms/inserted/token",
    );
  });

  it("falls back to OpenID Connect metadata after the path", async () => {
    const metadata = await authorizationServerMetadata(
      "https://realm.test/realms/acme",
    );
    expect(metadata?.token_endpoint).toBe(
      "https://realm.test/realms/acme/token",
    );
  });

  it("ignores metadata that names another issuer", async () => {
    expect(
      await authorizationServerMetadata("https://realm.test/realms/impostor"),
    ).toBeUndefined();
  });

  it("never uses the origin root's metadata for an issuer with a path", async () => {
    expect(
      await authorizationServerMetadata("https://realm.test/realms/gone"),
    ).toBeUndefined();
  });

  it("keeps finding root metadata for an issuer without a path", async () => {
    const metadata = await authorizationServerMetadata("https://crm.test");
    expect(metadata?.registration_endpoint).toBe("https://crm.test/register");
  });
});

describe("protected resource metadata", () => {
  it("finds the path-aware document when the 401 names none", async () => {
    const metadata = await resourceMetadata(
      "https://realm.test/mcp",
      undefined,
    );
    expect(metadata.authorization_servers).toEqual([
      "https://realm.test/realms/gone",
      "https://realm.test/realms/acme",
    ]);
  });

  it("follows the document the 401 named", async () => {
    const metadata = await resourceMetadata(
      "https://crm.test/mcp",
      "https://crm.test/.well-known/oauth-protected-resource",
    );
    expect(metadata.resource).toBe("https://crm.test/mcp");
  });
});

describe("connecting through an authorization server with a path", () => {
  it("signs in at the second listed authorization server and lists tools", async () => {
    const registered = await call("PUT", "/v1/orgs/{org}/mcp-servers/realm", {
      url: "https://realm.test/mcp",
    });
    expect(registered.body).toMatchObject({ auth: "oauth" });
    const started = await call<{ authorizationUrl: string }>(
      "POST",
      "/v1/orgs/{org}/mcp-servers/realm/connect",
    );
    expect(started.status).toBe(200);
    const authorize = new URL(started.body.authorizationUrl);
    expect(authorize.origin + authorize.pathname).toBe(
      "https://realm.test/realms/acme/authorize",
    );
    expect(authorize.searchParams.get("resource")).toBe(
      "https://realm.test/mcp",
    );
    const consent = await fetch(authorize, { redirect: "manual" });
    const back = new URL(consent.headers.get("location")!);
    const finished = await new Client(testEnv()).call(
      back.pathname + back.search,
    );
    expect(
      new URL(finished.headers.get("location")!).searchParams.get("connected"),
    ).toBe("realm");
    const tools = await call<Array<{ name: string }>>(
      "GET",
      "/v1/orgs/{org}/mcp-servers/realm/tools",
    );
    expect(tools.body.map((t) => t.name)).toEqual(["search_contacts"]);
  });
});
