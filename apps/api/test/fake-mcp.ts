// A remote MCP server behind OAuth (authorization code with PKCE and dynamic
// client registration), as the API Worker sees it on the internet in tests.
// It runs in Node as the test Worker's outbound service.

import { createHash, randomUUID } from "node:crypto";

const ORIGIN = "https://crm.test";

type Code = { challenge: string; redirectUri: string; clientId: string };

const codes = new Map<string, Code>();
const access = new Set<string>();
const refresh = new Set<string>();
export const seen: { authorization: string[]; foreign: number } = {
  authorization: [],
  foreign: 0,
};

// A legacy HTTP+SSE server (no auth): GET opens the stream, whose first
// event names where to POST, and replies arrive on the stream. `/sse` is
// well behaved, `/sse-foreign` points its endpoint at another origin, and
// `/sse-silent` never answers.
const FOREIGN = "https://elsewhere.test";
const streams = new Map<string, WritableStreamDefaultWriter<Uint8Array>>();
const encoder = new TextEncoder();

const openStream = (endpoint: (session: string) => string) => {
  const session = randomUUID();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  streams.set(session, writer);
  void writer.write(
    encoder.encode(`event: endpoint\ndata: ${endpoint(session)}\n\n`),
  );
  return new Response(readable, {
    headers: { "content-type": "text/event-stream" },
  });
};

const sseMessage = async (request: Request, url: URL) => {
  if (url.searchParams.has("keyed") && !keyed(request))
    return unauthorized(OAUTH_CHALLENGE);
  const writer = streams.get(url.searchParams.get("session") ?? "");
  if (!writer) return new Response("no such session", { status: 404 });
  const body = await request.json<{ id?: number; method: string }>();
  const result =
    body.method === "initialize"
      ? {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "legacy", version: "1" },
        }
      : body.method === "tools/list"
        ? {
            tools: [
              {
                name: "lookup_order",
                description: "Find an order",
                inputSchema: { type: "object" },
              },
            ],
          }
        : null;
  if (body.id !== undefined && url.searchParams.get("silent") === null)
    void writer.write(
      encoder.encode(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`,
      ),
    );
  return new Response("Accepted", { status: 202 });
};

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });

const issue = () => {
  const accessToken = `at-${randomUUID()}`;
  const refreshToken = `rt-${randomUUID()}`;
  access.add(accessToken);
  refresh.add(refreshToken);
  return json({
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: 3600,
  });
};

// A server that takes a static key (PRE-170): a personal access token and a
// tenant header, as `/keyed` (streamable HTTP) and `/sse-keyed` (legacy
// SSE, on the stream and on every message). Like GitHub, its 401 still
// points at OAuth metadata, so only the admin's choice makes it static.
export const STATIC_KEY = "pat-static-7Qm2Xc9Lr4";
const keyed = (request: Request) =>
  request.headers.get("authorization") === `Bearer ${STATIC_KEY}` &&
  request.headers.get("x-tenant") === "acme";

const unauthorized = (challenge: string) =>
  new Response("unauthorized", {
    status: 401,
    headers: { "www-authenticate": challenge },
  });

const OAUTH_CHALLENGE = `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`;

const rpc = async (
  request: Request,
  challenge = OAUTH_CHALLENGE,
  allowed?: (request: Request) => boolean,
) => {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (allowed ? !allowed(request) : !token || !access.has(token))
    return unauthorized(challenge);
  if (token) seen.authorization.push(token);
  const body = await request.json<{
    id?: number;
    method: string;
    params?: { name?: string; arguments?: { q?: string } };
  }>();
  if (body.id === undefined) return new Response(null, { status: 202 });
  if (body.method === "initialize")
    return json(
      {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "crm", version: "1" },
        },
      },
      { headers: { "mcp-session-id": "session-1" } },
    );
  if (body.method === "tools/list")
    return json({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        tools: [
          {
            name: "search_contacts",
            description: "Search CRM contacts",
            inputSchema: {
              type: "object",
              properties: { q: { type: "string" } },
            },
          },
        ],
      },
    });
  // Tool calls answer as an event stream, as streamable HTTP servers may.
  const result = {
    jsonrpc: "2.0",
    id: body.id,
    result: {
      content: [
        {
          type: "text",
          text: `Ada Lovelace, buyer (${body.params?.arguments?.q})`,
        },
      ],
    },
  };
  return new Response(`event: message\ndata: ${JSON.stringify(result)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};

// A server whose authorization server lives under a path, as multi-tenant
// identity providers do (PRE-172). Its 401 names no resource metadata, so
// the path-aware well-known URI has to be found. Of the authorization
// servers it lists, the first answers nothing, and the second publishes only
// OpenID Connect metadata after its path. The origin root carries another
// issuer's metadata, which a path-dropping client would wrongly use.
const REALM = "https://realm.test";
const ISSUER = `${REALM}/realms/acme`;

const realm = async (request: Request, url: URL) => {
  switch (url.pathname) {
    case "/mcp":
      return rpc(request, 'Bearer realm="mcp"');
    case "/.well-known/oauth-protected-resource/mcp":
      return json({
        resource: `${REALM}/mcp`,
        authorization_servers: [`${REALM}/realms/gone`, ISSUER],
      });
    case "/.well-known/oauth-authorization-server":
      return json({
        issuer: REALM,
        authorization_endpoint: `${REALM}/wrong/authorize`,
        token_endpoint: `${REALM}/wrong/token`,
        registration_endpoint: `${REALM}/wrong/register`,
      });
    // RFC 8414 path insertion, for a lookup test of its own.
    case "/.well-known/oauth-authorization-server/realms/inserted":
      return json({
        issuer: `${REALM}/realms/inserted`,
        authorization_endpoint: `${REALM}/realms/inserted/authorize`,
        token_endpoint: `${REALM}/realms/inserted/token`,
      });
    // Metadata that names another issuer is not this issuer's.
    case "/.well-known/oauth-authorization-server/realms/impostor":
      return json({
        issuer: `${REALM}/realms/acme`,
        authorization_endpoint: `${REALM}/realms/impostor/authorize`,
        token_endpoint: `${REALM}/realms/impostor/token`,
      });
    case "/realms/acme/.well-known/openid-configuration":
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        registration_endpoint: `${ISSUER}/register`,
      });
    case "/realms/acme/register":
    case "/realms/acme/authorize":
    case "/realms/acme/token":
      return oauth(request, url);
    default:
      return new Response("not found", { status: 404 });
  }
};

// The authorization server's endpoints, by their last path segment.
const oauth = async (request: Request, url: URL) => {
  switch (url.pathname.split("/").pop()) {
    case "register":
      return json({ client_id: `client-${randomUUID()}` }, { status: 201 });
    // The person approves at once.
    case "authorize": {
      const code = randomUUID();
      codes.set(code, {
        challenge: url.searchParams.get("code_challenge")!,
        redirectUri: url.searchParams.get("redirect_uri")!,
        clientId: url.searchParams.get("client_id")!,
      });
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state")!);
      return new Response(null, {
        status: 302,
        headers: { location: back.href },
      });
    }
    default: {
      const form = new URLSearchParams(await request.text());
      if (form.get("grant_type") === "refresh_token") {
        if (!refresh.delete(form.get("refresh_token") ?? ""))
          return json({ error: "invalid_grant" }, { status: 400 });
        return issue();
      }
      const pending = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        !pending ||
        pending.challenge !== challenge ||
        pending.redirectUri !== form.get("redirect_uri") ||
        pending.clientId !== form.get("client_id")
      )
        return json({ error: "invalid_grant" }, { status: 400 });
      return issue();
    }
  }
};

// Authorization servers that don't register clients, as Slack's, HubSpot's
// and GitHub's don't (PRE-171): the organization brings its own client. One
// takes the secret in the form, the other only as HTTP Basic, and each
// refuses a token request that doesn't authenticate its way.
export const OWN_CLIENT = { id: "own client/1", secret: "own-secret:7Zq#&=+" };
const OWN = {
  "https://post.test": "client_secret_post",
  "https://basic.test": "client_secret_basic",
} as const;
const ownTokenRequests: Array<{ origin: string; ok: boolean }> = [];

const ownAuthenticates = (
  method: (typeof OWN)[keyof typeof OWN],
  request: Request,
  form: URLSearchParams,
) => {
  if (method === "client_secret_post")
    return (
      !request.headers.has("authorization") &&
      form.get("client_id") === OWN_CLIENT.id &&
      form.get("client_secret") === OWN_CLIENT.secret
    );
  const [id, secret] = atob(
    (request.headers.get("authorization") ?? "").replace(/^Basic /, ""),
  )
    .split(":")
    .map((part) => decodeURIComponent(part.replaceAll("+", " ")));
  return (
    !form.has("client_secret") &&
    id === OWN_CLIENT.id &&
    secret === OWN_CLIENT.secret
  );
};

const ownServer = async (
  request: Request,
  url: URL,
  method: (typeof OWN)[keyof typeof OWN],
) => {
  switch (url.pathname) {
    case "/mcp":
      return rpc(
        request,
        `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`,
      );
    case "/.well-known/oauth-protected-resource":
      return json({
        resource: `${url.origin}/mcp`,
        authorization_servers: [url.origin],
      });
    case "/.well-known/oauth-authorization-server":
      return json({
        issuer: url.origin,
        authorization_endpoint: `${url.origin}/authorize`,
        token_endpoint: `${url.origin}/token`,
        token_endpoint_auth_methods_supported: [method],
        code_challenge_methods_supported: ["S256"],
      });
    case "/authorize":
      return oauth(request, url);
    // Test hook: how each token request authenticated, read from the Worker.
    case "/test/token-requests":
      return json(ownTokenRequests);
    case "/token": {
      const form = new URLSearchParams(await request.clone().text());
      const ok = ownAuthenticates(method, request, form);
      ownTokenRequests.push({ origin: url.origin, ok });
      if (!ok) return json({ error: "invalid_client" }, { status: 401 });
      return oauth(
        new Request(request.url, {
          method: "POST",
          body: new URLSearchParams({
            ...Object.fromEntries(form),
            client_id: OWN_CLIENT.id,
          }),
        }),
        url,
      );
    }
    default:
      return new Response("not found", { status: 404 });
  }
};

export const fakeMcp = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  if (url.origin === REALM) return realm(request, url);
  if (url.origin in OWN)
    return ownServer(request, url, OWN[url.origin as keyof typeof OWN]);
  if (url.origin === FOREIGN) {
    seen.foreign++;
    return new Response(null, { status: 202 });
  }
  if (url.origin !== ORIGIN)
    return new Response("no such host", { status: 502 });
  // The legacy endpoints answer only GET with a stream, as such servers do.
  if (url.pathname.startsWith("/sse") && request.method !== "GET")
    return new Response("method not allowed", { status: 405 });
  switch (url.pathname) {
    case "/.well-known/oauth-protected-resource":
      return json({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [ORIGIN],
        scopes_supported: ["contacts"],
      });
    case "/.well-known/oauth-authorization-server":
      return json({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/authorize`,
        token_endpoint: `${ORIGIN}/token`,
        registration_endpoint: `${ORIGIN}/register`,
        code_challenge_methods_supported: ["S256"],
      });
    case "/register":
    case "/authorize":
    case "/token":
      return oauth(request, url);
    // Test hook: every access token stops working, as when one expires early.
    case "/test/expire":
      access.clear();
      return new Response(null, { status: 204 });
    case "/mcp":
      return rpc(request);
    case "/keyed":
      return rpc(request, OAUTH_CHALLENGE, keyed);
    case "/sse-keyed":
      if (!keyed(request)) return unauthorized(OAUTH_CHALLENGE);
      return openStream((session) => `/messages?session=${session}&keyed`);
    // Test hook: what the legacy endpoints saw, read from the Worker.
    case "/test/seen":
      return json({ foreign: seen.foreign });
    case "/sse":
      return openStream((session) => `/messages?session=${session}`);
    case "/sse-foreign":
      return openStream((session) => `${FOREIGN}/messages?session=${session}`);
    case "/sse-silent":
      return openStream((session) => `/messages?session=${session}&silent`);
    case "/messages":
      return sseMessage(request, url);
    default:
      return new Response("not found", { status: 404 });
  }
};
