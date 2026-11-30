// MCP servers and their connections (mvp-surface "Source and MCP", design
// doc 03). The organization registers a server once and connects it once;
// every connection is the organization's. Which agents may use a server is a
// guardrail only an Admin or Owner loosens.

import { audit } from "@preprocess/db/audit";
import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { agents } from "@preprocess/db/schema/access";
import {
  mcpAuthorizations,
  mcpConnections,
  mcpGrants,
  mcpServers,
} from "@preprocess/db/schema/mcp";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { and, eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

import {
  actor,
  eventBase,
  requireAdmin,
  type OrgVariables,
} from "../caller.ts";
import { trackEvent } from "../analytics.ts";
import type { Env } from "../env.ts";
import {
  clientSecret,
  listTools,
  detectServer,
  McpError,
  mcpSession,
  pkce,
  refreshConnection,
  registerClient,
  saveConnection,
  savedHeaders,
  sealClientSecret,
  tokenRequest,
  Unauthorized,
} from "../mcp.ts";
import { AGENT_SLUG, syncAgents } from "../deploy.ts";
import { pokeSync } from "../sync/publish.ts";

type Ctx = { Bindings: Env; Variables: OrgVariables };
export const mcpRoutes = new OpenAPIHono<Ctx>({
  defaultHook: (result, c) => {
    if (!result.success)
      return c.json(
        {
          error: {
            code: "invalid_request",
            message: result.error.issues
              .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
              .join("; "),
          },
        },
        400,
      );
  },
});

const Transport = z.enum(["streamable_http", "sse"]).openapi({
  description:
    "How Preprocess reaches the server, detected at registration: streamable HTTP, or the deprecated HTTP+SSE transport when the server only speaks that. Read-only.",
});

const Auth = z.enum(["none", "oauth", "headers"]).openapi({
  description:
    "How Preprocess authenticates to the server: not at all, an OAuth sign-in, or static headers an admin saved, such as an API key or bearer token.",
});

const McpServer = z
  .object({
    slug: z.string(),
    url: z.string(),
    auth: Auth,
    transport: Transport,
    agents: z
      .array(z.string())
      .openapi({ description: "Slugs of the agents granted this server" }),
    oauthClient: z
      .object({ clientId: z.string(), secretSet: z.boolean() })
      .nullable()
      .openapi({
        description:
          "The organization's own OAuth client, when it gave one: its ID and whether a secret is saved, never the secret",
      }),
    connection: z
      .object({
        status: z.enum(["active", "needs_reauth", "revoked"]),
        connectedBy: z.string(),
        updatedAt: z.string(),
        headers: z.array(z.string()).optional().openapi({
          description:
            "For static headers, the names of the saved headers. Their values are never returned.",
        }),
      })
      .nullable()
      .openapi({
        description:
          "The organization's connection; never a token or header value",
      }),
  })
  .openapi("McpServer");

const ServerParams = z.object({ org: z.string(), server: z.string() });

// RFC 9110 field names, and the headers the MCP transports set themselves.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[^\r\n\0]*$/;
const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "mcp-protocol-version",
  "mcp-session-id",
  "transfer-encoding",
]);
const GrantParams = ServerParams.extend({ agent: z.string() });

const callbackUrl = (env: Env) => `${env.APP_URL}/v1/mcp/oauth/callback`;

const mcpFailure = (error: unknown): never => {
  if (error instanceof McpError || error instanceof Unauthorized)
    throw new HTTPException(502, { message: error.message });
  throw error;
};

const findServer = async (env: Env, org: OrgVariables["org"], slug: string) => {
  const [server] = await withOrg(env, org, (tx) =>
    tx.select().from(mcpServers).where(eq(mcpServers.slug, slug)),
  );
  if (!server)
    throw new HTTPException(404, { message: "MCP server not found" });
  return server;
};

mcpRoutes.openapi(
  createRoute({
    method: "get",
    path: "/mcp-servers",
    tags: ["MCP servers"],
    summary: "List the organization's MCP servers and connection status",
    request: { params: z.object({ org: z.string() }) },
    responses: {
      200: {
        description: "Servers, their grants and connections",
        content: { "application/json": { schema: z.array(McpServer) } },
      },
    },
  }),
  async (c) => {
    const list = await withOrg(c.env, c.var.org, async (tx) => {
      const servers = await tx
        .select()
        .from(mcpServers)
        .orderBy(mcpServers.slug);
      const grants = await tx
        .select({ serverId: mcpGrants.serverId, slug: agents.slug })
        .from(mcpGrants)
        .innerJoin(agents, eq(agents.id, mcpGrants.agentId));
      const connections = await tx
        .select({
          serverId: mcpConnections.serverId,
          status: mcpConnections.status,
          connectedBy: mcpConnections.connectedBy,
          updatedAt: mcpConnections.updatedAt,
          headerNames: mcpConnections.headerNames,
        })
        .from(mcpConnections);
      return servers.map((s) => {
        const connection = connections.find((x) => x.serverId === s.id);
        return {
          slug: s.slug,
          url: s.url,
          auth: s.auth,
          transport: s.transport,
          agents: grants.filter((g) => g.serverId === s.id).map((g) => g.slug),
          oauthClient: s.ownClientId
            ? { clientId: s.ownClientId, secretSet: s.ownClientSecret !== null }
            : null,
          connection: connection
            ? {
                status: connection.status,
                connectedBy: connection.connectedBy,
                updatedAt: connection.updatedAt.toISOString(),
                ...(connection.headerNames && {
                  headers: connection.headerNames,
                }),
              }
            : null,
        };
      });
    });
    return c.json(list, 200);
  },
);

mcpRoutes.openapi(
  createRoute({
    method: "put",
    path: "/mcp-servers/{server}",
    tags: ["MCP servers"],
    summary:
      "Register a remote MCP server under the name agent code uses for it; a new URL drops the connection",
    request: {
      params: ServerParams,
      body: {
        content: {
          "application/json": {
            schema: z.object({
              url: z.url({
                protocol: /^https$/,
                error: "MCP server URLs must be full https:// URLs",
              }),
              auth: Auth.optional().openapi({
                description:
                  "How to authenticate. Omit it to detect: a server that accepts an unauthenticated session is none, and one that answers 401 is oauth.",
              }),
              headers: z
                .array(
                  z.object({
                    name: z
                      .string()
                      .regex(HEADER_NAME, "header names must be HTTP tokens")
                      .refine(
                        (name) => !RESERVED_HEADERS.has(name.toLowerCase()),
                        "Preprocess sets this header itself",
                      ),
                    value: z
                      .string()
                      .min(1)
                      .max(8192)
                      .regex(HEADER_VALUE, "header values must be one line")
                      .optional()
                      .openapi({
                        description:
                          "Write-only. Omit it to keep the value already saved under this name.",
                      }),
                  }),
                )
                .min(1)
                .max(20)
                .optional()
                .openapi({
                  description:
                    "With auth headers: every header to send on each request, such as Authorization: Bearer <token> or X-API-Key. Headers not listed are removed.",
                }),
              oauthClient: z
                .object({
                  clientId: z.string().min(1).max(512),
                  clientSecret: z.string().min(1).max(4096).optional().openapi({
                    description:
                      "Write-only. Omit it for a public client, or to keep the secret already saved for the same client ID and URL.",
                  }),
                })
                .nullable()
                .optional()
                .openapi({
                  description:
                    "With auth oauth: an OAuth client you created with the provider, for authorization servers that don't register clients. Preprocess uses it instead of registering. null removes it; omitting it keeps the saved one while the URL stays the same.",
                }),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: "Registered",
        content: {
          "application/json": {
            schema: z.object({
              slug: z.string(),
              auth: Auth,
              transport: Transport,
            }),
          },
        },
      },
    },
  }),
  async (c) => {
    requireAdmin(c.var.caller);
    const { server: slug } = c.req.valid("param");
    const {
      url,
      auth: chosen,
      headers: entries,
      oauthClient: own,
    } = c.req.valid("json");
    if (!AGENT_SLUG.test(slug))
      throw new HTTPException(400, {
        message: `MCP server names must match ${AGENT_SLUG}`,
      });
    if ((chosen === "headers") !== (entries !== undefined))
      throw new HTTPException(400, {
        message:
          'headers require auth set to "headers", and auth "headers" requires at least one header',
      });
    if (own && chosen !== "oauth")
      throw new HTTPException(400, {
        message: 'an OAuth client requires auth set to "oauth"',
      });
    const names = (entries ?? []).map((h) => h.name.toLowerCase());
    if (new Set(names).size !== names.length)
      throw new HTTPException(400, {
        message: "each header name can only be used once",
      });
    const [current] = await withOrg(c.env, c.var.org, (tx) =>
      tx.select().from(mcpServers).where(eq(mcpServers.slug, slug)),
    );
    // A value left out keeps the one saved under that name, as long as the
    // URL stays the same: saved headers never go to another server.
    const kept =
      entries && current?.url === url && current.auth === "headers"
        ? await withOrg(c.env, c.var.org, (tx) =>
            savedHeaders(c.env, tx, c.var.org, current.id),
          )
        : {};
    const headers: Record<string, string> = {};
    for (const entry of entries ?? []) {
      const value = entry.value ?? kept[entry.name];
      if (value === undefined)
        throw new HTTPException(400, {
          message: `enter a value for the ${entry.name} header`,
        });
      headers[entry.name] = value;
    }
    // Without a choice, a server that refuses an unauthenticated session
    // wants an OAuth sign-in and one that accepts it needs nothing. Saved
    // headers are probed with, and a server that still refuses them is
    // refused here, before anything is stored.
    const detected = await detectServer(url, headers).catch(mcpFailure);
    if (chosen === "headers" && detected.auth === "oauth")
      throw new HTTPException(422, {
        message: "the MCP server rejected these headers",
      });
    if (chosen === "none" && detected.auth === "oauth")
      throw new HTTPException(422, {
        message: "the MCP server requires credentials",
      });
    const auth = chosen ?? detected.auth;
    const { transport } = detected;
    const saved = await withOrg(c.env, c.var.org, async (tx) => {
      const [existing] = await tx
        .select()
        .from(mcpServers)
        .where(eq(mcpServers.slug, slug));
      const unchanged =
        existing?.url === url &&
        existing.auth === auth &&
        existing.transport === transport;
      const id = existing?.id ?? newId("mcpServer");
      const sameUrl = existing?.url === url;
      // The organization's own OAuth client: replaced when given, kept while
      // the URL and method stay, and dropped with either. A secret left out
      // is kept only for the same client ID.
      type Client = Partial<
        Pick<
          typeof mcpServers.$inferInsert,
          "ownClientId" | "ownClientSecret" | "ownClientKeyVersion"
        >
      >;
      const none = {
        ownClientId: null,
        ownClientSecret: null,
        ownClientKeyVersion: null,
      };
      let client: Client = {};
      if (auth !== "oauth" || own === null || (!sameUrl && !own)) client = none;
      else if (own)
        client = {
          ownClientId: own.clientId,
          ...(own.clientSecret !== undefined
            ? await sealClientSecret(c.env, tx, c.var.org, id, own.clientSecret)
            : sameUrl && existing.ownClientId === own.clientId
              ? {}
              : { ownClientSecret: null, ownClientKeyVersion: null }),
        };
      const clientChanged =
        (client.ownClientId !== undefined &&
          client.ownClientId !== (existing?.ownClientId ?? null)) ||
        (client.ownClientSecret !== undefined &&
          (client.ownClientSecret !== null ||
            (existing?.ownClientSecret ?? null) !== null));
      if (unchanged && auth !== "headers" && !clientChanged) return null;
      if (existing && (!unchanged || clientChanged)) {
        // A new URL, method or client needs a new sign-in.
        await tx
          .update(mcpServers)
          .set({ url, auth, transport, oauthClient: null, ...client })
          .where(eq(mcpServers.id, id));
        await tx.delete(mcpConnections).where(eq(mcpConnections.serverId, id));
      } else if (!existing)
        await tx.insert(mcpServers).values({
          id,
          organizationId: c.var.org,
          slug,
          url,
          auth,
          transport,
          createdBy: actor(c.var.caller).actorId,
          ...client,
        });
      if (auth === "headers")
        await saveConnection(
          c.env,
          tx,
          c.var.org,
          id,
          { headers },
          actor(c.var.caller).actorId,
        );
      await audit(tx, {
        ...eventBase(c.var),
        action: existing ? "mcp_server.updated" : "mcp_server.created",
        targetType: "mcp_server",
        targetId: id,
        data: {
          server: slug,
          url,
          auth,
          transport,
          ...(auth === "headers" && { headers: Object.keys(headers) }),
          ...(clientChanged && {
            oauthClient: client.ownClientId ?? null,
          }),
        },
      });
      return id;
    });
    // A server that takes no sign-in is connected once it is saved.
    if (saved && auth !== "oauth")
      await trackEvent(
        c.env,
        "mcp_connected",
        c.var.org,
        c.var.caller.type === "person" ? c.var.caller.userId : null,
        { mcp_server_id: saved, auth },
      );
    return c.json({ slug, auth, transport }, 200);
  },
);

mcpRoutes.openapi(
  createRoute({
    method: "delete",
    path: "/mcp-servers/{server}",
    tags: ["MCP servers"],
    summary:
      "Remove an MCP server and its connection; refused while agents are granted it",
    request: { params: ServerParams },
    responses: { 204: { description: "Removed" } },
  }),
  async (c) => {
    requireAdmin(c.var.caller);
    const server = await findServer(
      c.env,
      c.var.org,
      c.req.valid("param").server,
    );
    await withOrg(c.env, c.var.org, async (tx) => {
      const granted = await tx
        .select({ slug: agents.slug })
        .from(mcpGrants)
        .innerJoin(agents, eq(agents.id, mcpGrants.agentId))
        .where(eq(mcpGrants.serverId, server.id));
      if (granted.length)
        throw new HTTPException(409, {
          message: `agents are granted this server: ${granted.map((g) => g.slug).join(", ")}`,
        });
      await tx.delete(mcpServers).where(eq(mcpServers.id, server.id));
      await audit(tx, {
        ...eventBase(c.var),
        action: "mcp_server.deleted",
        targetType: "mcp_server",
        targetId: server.id,
        data: { server: server.slug },
      });
    });
    return c.body(null, 204);
  },
);

const grantChange =
  (grant: boolean) =>
  async (c: Parameters<Parameters<typeof mcpRoutes.openapi>[1]>[0]) => {
    requireAdmin(c.var.caller);
    const { server: slug, agent: agentSlug } = c.req.param() as z.infer<
      typeof GrantParams
    >;
    await withOrg(c.env, c.var.org, async (tx) => {
      const [server] = await tx
        .select()
        .from(mcpServers)
        .where(eq(mcpServers.slug, slug));
      const [agent] = await tx
        .select()
        .from(agents)
        .where(eq(agents.slug, agentSlug));
      if (!server || !agent)
        throw new HTTPException(404, {
          message: "MCP server or agent not found",
        });
      if (grant)
        await tx
          .insert(mcpGrants)
          .values({
            organizationId: c.var.org,
            serverId: server.id,
            agentId: agent.id,
            grantedBy: actor(c.var.caller).actorId,
          })
          .onConflictDoNothing();
      else
        await tx
          .delete(mcpGrants)
          .where(
            and(
              eq(mcpGrants.serverId, server.id),
              eq(mcpGrants.agentId, agent.id),
            ),
          );
      await audit(tx, {
        ...eventBase(c.var),
        action: grant ? "mcp_server.granted" : "mcp_server.revoked",
        targetType: "mcp_server",
        targetId: server.id,
        data: { server: slug, agent: agent.id },
      });
      // Live deployments recompute what they wait for.
      await syncAgents(tx, c.var.org, [agent.id]);
    });
    return c.body(null, 204);
  };

mcpRoutes.openapi(
  createRoute({
    method: "put",
    path: "/mcp-servers/{server}/agents/{agent}",
    tags: ["MCP servers"],
    summary:
      "Let an agent's code use this MCP server (loosens a guardrail; Admin or Owner)",
    request: { params: GrantParams },
    responses: { 204: { description: "Granted" } },
  }),
  grantChange(true),
);

mcpRoutes.openapi(
  createRoute({
    method: "delete",
    path: "/mcp-servers/{server}/agents/{agent}",
    tags: ["MCP servers"],
    summary: "Stop an agent's code using this MCP server",
    request: { params: GrantParams },
    responses: { 204: { description: "Revoked" } },
  }),
  grantChange(false),
);

mcpRoutes.openapi(
  createRoute({
    method: "post",
    path: "/mcp-servers/{server}/connect",
    tags: ["MCP servers"],
    summary:
      "Start the organization's OAuth sign-in to an MCP server; open the returned URL in a browser",
    request: { params: ServerParams },
    responses: {
      200: {
        description: "Where to sign in",
        content: {
          "application/json": {
            schema: z.object({ authorizationUrl: z.string() }),
          },
        },
      },
    },
  }),
  async (c) => {
    requireAdmin(c.var.caller);
    const server = await findServer(
      c.env,
      c.var.org,
      c.req.valid("param").server,
    );
    if (server.auth !== "oauth")
      throw new HTTPException(409, {
        message:
          server.auth === "headers"
            ? "this MCP server uses saved headers rather than OAuth sign-in"
            : "this MCP server needs no sign-in",
      });
    const redirectUri = callbackUrl(c.env);
    let client = server.oauthClient;
    if (!client) {
      const resourceMetadata = await mcpSession(
        server.url,
        server.transport,
        {},
        () => Promise.resolve(undefined),
      ).catch((error: unknown) =>
        error instanceof Unauthorized
          ? error.resourceMetadata
          : mcpFailure(error),
      );
      client = await registerClient(
        server.url,
        resourceMetadata,
        redirectUri,
        server.ownClientId
          ? {
              clientId: server.ownClientId,
              hasSecret: server.ownClientSecret !== null,
            }
          : undefined,
      ).catch(mcpFailure);
      const registered = client;
      await withOrg(c.env, c.var.org, (tx) =>
        tx
          .update(mcpServers)
          .set({ oauthClient: registered })
          .where(eq(mcpServers.id, server.id)),
      );
    }
    const { verifier, challenge } = await pkce();
    const id = newId("mcpAuthorization");
    await withOrg(c.env, c.var.org, (tx) =>
      tx.insert(mcpAuthorizations).values({
        id,
        organizationId: c.var.org,
        serverId: server.id,
        codeVerifier: verifier,
        redirectUri,
        createdBy: actor(c.var.caller).actorId,
        expiresAt: new Date(Date.now() + 600_000),
      }),
    );
    const url = new URL(client.authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: `${c.var.org}.${id}`,
      resource: client.resource,
      ...(client.scope && { scope: client.scope }),
    }).toString();
    return c.json({ authorizationUrl: url.href }, 200);
  },
);

mcpRoutes.openapi(
  createRoute({
    method: "get",
    path: "/mcp-servers/{server}/tools",
    tags: ["MCP servers"],
    summary:
      "List the tools an MCP server offers, through the organization's connection",
    request: { params: ServerParams },
    responses: {
      200: {
        description: "Tools",
        content: {
          "application/json": {
            schema: z.array(
              z.object({
                name: z.string(),
                description: z.string().optional(),
                inputSchema: z.unknown(),
              }),
            ),
          },
        },
      },
    },
  }),
  async (c) => {
    const server = await findServer(
      c.env,
      c.var.org,
      c.req.valid("param").server,
    );
    return c.json(
      await listTools(c.env, c.var.org, server).catch(mcpFailure),
      200,
    );
  },
);

mcpRoutes.openapi(
  createRoute({
    method: "post",
    path: "/mcp-servers/{server}/connection/refresh",
    tags: ["MCP servers"],
    summary: "Refresh the organization's token for an MCP server now",
    request: { params: ServerParams },
    responses: { 204: { description: "Refreshed" } },
  }),
  async (c) => {
    requireAdmin(c.var.caller);
    const server = await findServer(
      c.env,
      c.var.org,
      c.req.valid("param").server,
    );
    if (server.auth !== "oauth")
      throw new HTTPException(409, {
        message: "only OAuth connections can be refreshed",
      });
    await refreshConnection(c.env, c.var.org, server).catch(mcpFailure);
    return c.body(null, 204);
  },
);

mcpRoutes.openapi(
  createRoute({
    method: "delete",
    path: "/mcp-servers/{server}/connection",
    tags: ["MCP servers"],
    summary: "Revoke the organization's connection to an MCP server",
    request: { params: ServerParams },
    responses: { 204: { description: "Revoked" } },
  }),
  async (c) => {
    requireAdmin(c.var.caller);
    const server = await findServer(
      c.env,
      c.var.org,
      c.req.valid("param").server,
    );
    await withOrg(c.env, c.var.org, async (tx) => {
      await tx
        .delete(mcpConnections)
        .where(eq(mcpConnections.serverId, server.id));
      await audit(tx, {
        ...eventBase(c.var),
        action: "mcp_connection.revoked",
        targetType: "mcp_server",
        targetId: server.id,
        data: { server: server.slug },
      });
    });
    return c.body(null, 204);
  },
);

// The OAuth redirect. It carries no session: the state names the
// organization and a sign-in that only the connect route created. It sends
// the browser back to the app's Integrations page with the outcome, as a
// fixed code rather than a message, so the link can't put words in the app.
export const mcpCallback = new OpenAPIHono<{ Bindings: Env }>();

class SignInFailed extends Error {
  constructor(readonly reason: "cancelled" | "expired" | "refused") {
    super(reason);
  }
}

mcpCallback.get("/mcp/oauth/callback", async (c) => {
  const back = new URL("/settings/organization/integrations", c.env.APP_URL);
  try {
    back.searchParams.set(
      "connected",
      await completeSignIn(c.env, (name) => c.req.query(name)),
    );
  } catch (error) {
    if (!(error instanceof SignInFailed)) throw error;
    back.searchParams.set("connect_error", error.reason);
  }
  return c.redirect(back.href, 303);
});

const completeSignIn = async (
  env: Env,
  query: (name: string) => string | undefined,
) => {
  const [org, id] = (query("state") ?? "").split(".");
  const code = query("code");
  if (!org || !id || !code) throw new SignInFailed("cancelled");
  const organization = orgId(org);
  // Set once the server is known, for a refused sign-in's event.
  let refused = null as { server: string; by: string } | null;
  const connected = await withOrg(env, organization, async (tx) => {
    const [pending] = await tx
      .delete(mcpAuthorizations)
      .where(eq(mcpAuthorizations.id, id))
      .returning();
    if (!pending || pending.expiresAt < new Date())
      throw new SignInFailed("expired");
    const [server] = await tx
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.id, pending.serverId));
    if (!server?.oauthClient) throw new SignInFailed("expired");
    const tokens = await tokenRequest(
      server.oauthClient,
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.redirectUri,
        code_verifier: pending.codeVerifier,
      },
      await clientSecret(env, tx, organization, server),
    ).catch(() => {
      refused = { server: server.id, by: pending.createdBy };
      throw new SignInFailed("refused");
    });
    await saveConnection(
      env,
      tx,
      organization,
      server.id,
      tokens,
      pending.createdBy,
    );
    await audit(tx, {
      organizationId: organization,
      actorType: pending.createdBy.startsWith("key_") ? "api_key" : "person",
      actorId: pending.createdBy,
      action: "mcp_connection.connected",
      targetType: "mcp_server",
      targetId: server.id,
      data: { server: server.slug },
    });
    return { slug: server.slug, id: server.id, by: pending.createdBy };
  }).catch(async (error: unknown) => {
    if (refused)
      await trackEvent(
        env,
        "mcp_auth_failed",
        org,
        refused.by.startsWith("key_") ? null : refused.by,
        { mcp_server_id: refused.server, step: "sign_in" },
      );
    throw error;
  });
  await trackEvent(
    env,
    "mcp_connected",
    org,
    connected.by.startsWith("key_") ? null : connected.by,
    { mcp_server_id: connected.id, auth: "oauth" },
  );
  await pokeSync(env, org, ["settings:integrations"]);
  return connected.slug;
};
