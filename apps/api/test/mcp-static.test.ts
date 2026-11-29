// Static headers for remote MCP servers (PRE-170): an API key or bearer
// token an admin saves, sent on every request over both transports, and
// never returned, audited or logged. The fake server is in fake-mcp.ts.

import { env } from "cloudflare:workers";
import { readAuditEvents } from "@preprocess/db/audit";
import { orgId, withOrg, type OrgId } from "@preprocess/db/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { STATIC_KEY } from "./fake-mcp.ts";
import { Client, createOrganization, signUp, testEnv } from "./helpers.ts";

type Who = { org: OrgId; client: Client };
type Server = {
  slug: string;
  auth: string;
  transport: string;
  connection: { status: string; headers?: string[] } | null;
};

const seedOrg = async (name: string): Promise<Who> => {
  const { client } = await signUp(name);
  const org = orgId(await createOrganization(client, name));
  const created = await client.call<{ key: string }>(
    "/api/auth/api-key/create",
    { body: { name: "deploy", organizationId: org } },
  );
  return {
    org,
    client: new Client(testEnv(), {
      authorization: `Bearer ${created.body.key}`,
    }),
  };
};

const call = <T = unknown>(
  who: Who,
  method: string,
  path: string,
  body?: unknown,
) =>
  who.client.call<T>(path.replace("{org}", who.org), {
    method,
    ...(body !== undefined && { body }),
  });

const HEADERS = [
  { name: "Authorization", value: `Bearer ${STATIC_KEY}` },
  { name: "X-Tenant", value: "acme" },
];

let a: Who;
let b: Who;
const logged: unknown[][] = [];

beforeAll(async () => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level].bind(console);
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
      original(...args);
    });
  }
  a = await seedOrg("Static Co");
  b = await seedOrg("Other Co");
});

afterAll(() => vi.restoreAllMocks());

const servers = async (who: Who) =>
  (await call<Server[]>(who, "GET", "/v1/orgs/{org}/mcp-servers")).body;

describe("static headers", () => {
  it("still classes a server that answers 401 as OAuth when no method is chosen", async () => {
    const detected = await call(a, "PUT", "/v1/orgs/{org}/mcp-servers/gh", {
      url: "https://crm.test/keyed",
    });
    expect(detected.body).toMatchObject({ auth: "oauth" });
  });

  it("refuses headers the server rejects and keeps what was saved", async () => {
    const refused = await call<{ error: string }>(
      a,
      "PUT",
      "/v1/orgs/{org}/mcp-servers/gh",
      {
        url: "https://crm.test/keyed",
        auth: "headers",
        headers: [{ name: "Authorization", value: "Bearer wrong" }],
      },
    );
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain("rejected these headers");
    expect((await servers(a))[0]).toMatchObject({ auth: "oauth" });
  });

  it("saves headers the admin chose, though the server answered 401 without them", async () => {
    const saved = await call(a, "PUT", "/v1/orgs/{org}/mcp-servers/gh", {
      url: "https://crm.test/keyed",
      auth: "headers",
      headers: HEADERS,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({
      slug: "gh",
      auth: "headers",
      transport: "streamable_http",
    });
    expect(JSON.stringify(saved.body)).not.toContain(STATIC_KEY);
  });

  it("lists the header names as set and never their values", async () => {
    const list = await servers(a);
    expect(list).toMatchObject([
      {
        slug: "gh",
        auth: "headers",
        connection: {
          status: "active",
          headers: ["Authorization", "X-Tenant"],
        },
      },
    ]);
    expect(JSON.stringify(list)).not.toContain(STATIC_KEY);
    expect(JSON.stringify(list)).not.toContain("acme");
  });

  it("sends the headers on every streamable HTTP request", async () => {
    const tools = await call<Array<{ name: string }>>(
      a,
      "GET",
      "/v1/orgs/{org}/mcp-servers/gh/tools",
    );
    expect(tools.status).toBe(200);
    expect(tools.body.map((t) => t.name)).toEqual(["search_contacts"]);
  });

  it("keeps a saved value the admin leaves out and replaces one they enter", async () => {
    const kept = await call(a, "PUT", "/v1/orgs/{org}/mcp-servers/gh", {
      url: "https://crm.test/keyed",
      auth: "headers",
      headers: [{ name: "Authorization" }, { name: "X-Tenant" }],
    });
    expect(kept.status).toBe(200);
    expect(
      (await call(a, "GET", "/v1/orgs/{org}/mcp-servers/gh/tools")).status,
    ).toBe(200);
    const replaced = await call(a, "PUT", "/v1/orgs/{org}/mcp-servers/gh", {
      url: "https://crm.test/keyed",
      auth: "headers",
      headers: [
        { name: "Authorization" },
        { name: "X-Tenant", value: "other" },
      ],
    });
    expect(replaced.status).toBe(422);
    expect(
      (await call(a, "GET", "/v1/orgs/{org}/mcp-servers/gh/tools")).status,
    ).toBe(200);
  });

  it("never sends saved values to a new URL", async () => {
    const moved = await call<{ error: string }>(
      a,
      "PUT",
      "/v1/orgs/{org}/mcp-servers/gh",
      {
        url: "https://crm.test/sse-keyed",
        auth: "headers",
        headers: [{ name: "Authorization" }, { name: "X-Tenant" }],
      },
    );
    expect(moved.status).toBe(400);
    expect(moved.body.error).toContain("enter a value");
  });

  it("sends the headers on the legacy SSE stream and its messages", async () => {
    const saved = await call(a, "PUT", "/v1/orgs/{org}/mcp-servers/legacy", {
      url: "https://crm.test/sse-keyed",
      auth: "headers",
      headers: HEADERS,
    });
    expect(saved.body).toMatchObject({ auth: "headers", transport: "sse" });
    const tools = await call<Array<{ name: string }>>(
      a,
      "GET",
      "/v1/orgs/{org}/mcp-servers/legacy/tools",
    );
    expect(tools.body.map((t) => t.name)).toEqual(["lookup_order"]);
  });

  it("has nothing to sign in to or refresh", async () => {
    expect(
      (await call(a, "POST", "/v1/orgs/{org}/mcp-servers/gh/connect")).status,
    ).toBe(409);
    expect(
      (
        await call(
          a,
          "POST",
          "/v1/orgs/{org}/mcp-servers/gh/connection/refresh",
        )
      ).status,
    ).toBe(409);
  });

  it("refuses headers Preprocess sets itself, repeated names and missing values", async () => {
    const put = (headers: unknown, auth = "headers") =>
      call(a, "PUT", "/v1/orgs/{org}/mcp-servers/bad", {
        url: "https://crm.test/keyed",
        auth,
        headers,
      });
    expect((await put([{ name: "Mcp-Session-Id", value: "x" }])).status).toBe(
      400,
    );
    expect((await put([{ name: "Bad Name", value: "x" }])).status).toBe(400);
    expect((await put([{ name: "X-A", value: "a\nb" }])).status).toBe(400);
    expect(
      (
        await put([
          { name: "X-A", value: "1" },
          { name: "x-a", value: "2" },
        ])
      ).status,
    ).toBe(400);
    expect((await put([{ name: "X-A" }])).status).toBe(400);
    expect((await put(undefined)).status).toBe(400);
  });

  it("audits header names without their values", async () => {
    const events = await withOrg(env, a.org, (tx) =>
      readAuditEvents(tx, a.org),
    );
    expect(events.map((e) => e.action)).toContain("mcp_server.updated");
    expect(JSON.stringify(events)).toContain("X-Tenant");
    expect(JSON.stringify(events)).not.toContain(STATIC_KEY);
  });

  it("keeps the headers from another organization", async () => {
    expect(await servers(b)).toEqual([]);
    expect(
      (await call(b, "GET", "/v1/orgs/{org}/mcp-servers/gh/tools")).status,
    ).toBe(404);
  });

  it("never logs a saved value", () => {
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain(STATIC_KEY);
  });
});
