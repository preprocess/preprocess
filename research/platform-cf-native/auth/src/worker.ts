// Spike Worker: Better Auth on local D1 inside workerd.
//
// x-variant selects the configuration (one cached instance per variant per
// isolate):
//   plain   database: env.DB (Better Auth's built-in D1 Kysely dialect)
//   cookie  plain + session.cookieCache
//   kv      plain + secondaryStorage on KV, API keys in secondary storage,
//           verification rows kept in D1 (KV has no atomic getAndDelete)
//   do      plain + secondaryStorage on one SQLite Durable Object (atomic
//           getAndDelete/increment), API keys in secondary storage
//   drizzle drizzle-orm/d1 + drizzleAdapter(provider "sqlite", transaction: true)
//   perreq  plain, but betterAuth() is built on every request (as
//           apps/api/src/auth.ts does today)
//   perreq-novalidate  perreq + advanced.database.validateSchema: false
//
// Every response carries x-d1-queries / x-d1-batches / x-kv-ops (secondary
// storage calls, KV or Durable Object) for the request, counted by wrapping
// the bindings.
import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import { baseOptions } from "./auth-options.ts";
import * as drizzleSchema from "./drizzle-schema.ts";
export { OrgAudit } from "./org-audit.ts";
export { AuthStore } from "./auth-store.ts";

type Env = {
  DB: D1Database;
  KV: KVNamespace;
  ORG_AUDIT: DurableObjectNamespace<import("./org-audit.ts").OrgAudit>;
  AUTH_STORE: DurableObjectNamespace<import("./auth-store.ts").AuthStore>;
  BETTER_AUTH_SECRET: string;
  SCIM_HASH_SECRET: string;
};
type Counter = { d1: number; batches: number; kv: number; sql: string[] };
const counter = new AsyncLocalStorage<Counter>();

const countedD1 = (db: D1Database) =>
  new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare")
        return (query: string) => {
          const c = counter.getStore();
          if (c) {
            c.d1++;
            c.sql.push(query);
          }
          return target.prepare(query);
        };
      if (prop === "batch")
        return (statements: D1PreparedStatement[]) => {
          const c = counter.getStore();
          if (c) c.batches++;
          return target.batch(statements);
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

const countKv = () => {
  const c = counter.getStore();
  if (c) c.kv++;
};
const kvStorage = (kv: KVNamespace) => ({
  get: (key: string) => (countKv(), kv.get(key)),
  set: (key: string, value: string, ttl?: number) => (
    countKv(),
    // KV's minimum expirationTtl is 60 seconds.
    kv.put(key, value, ttl ? { expirationTtl: Math.max(60, ttl) } : undefined)
  ),
  delete: (key: string) => (countKv(), kv.delete(key)),
  // Not atomic: KV has no compare-and-delete or increment. Two concurrent
  // callers can both read the value before either deletes it.
  getAndDelete: async (key: string) => {
    countKv();
    const value = await kv.get(key);
    if (value !== null) (countKv(), await kv.delete(key));
    return value;
  },
  increment: async (key: string, ttl: number) => {
    countKv();
    const next = Number((await kv.get(key)) ?? 0) + 1;
    countKv();
    await kv.put(key, String(next), { expirationTtl: Math.max(60, ttl) });
    return next;
  },
});

// A stub is an I/O object tied to the request that made it, and the auth
// instance outlives requests, so each call takes a fresh stub.
const doStorage = (env: Env) => {
  const id = env.AUTH_STORE.idFromName("global");
  const store = {
    get: (key: string) => env.AUTH_STORE.get(id).get(key),
    getAndDelete: (key: string) => env.AUTH_STORE.get(id).getAndDelete(key),
    increment: (key: string, ttl: number) => env.AUTH_STORE.get(id).increment(key, ttl),
    set: (key: string, value: string, ttl?: number) => env.AUTH_STORE.get(id).set(key, value, ttl),
    delete: (key: string) => env.AUTH_STORE.get(id).delete(key),
  };
  return {
    get: (key: string) => (countKv(), store.get(key)),
    getAndDelete: (key: string) => (countKv(), store.getAndDelete(key)),
    increment: (key: string, ttl: number) => (countKv(), store.increment(key, ttl)),
    set: (key: string, value: string, ttl?: number) => (countKv(), store.set(key, value, ttl)),
    delete: (key: string) => (countKv(), store.delete(key)),
  };
};

const build = (env: Env, variant: string) => {
  const db = countedD1(env.DB);
  const base = baseOptions(env.BETTER_AUTH_SECRET, {
    scimSecret: env.SCIM_HASH_SECRET,
    apiKeyStorage: variant === "kv" || variant === "do" ? "secondary-storage" : "database",
    // No mailbox: the spike keeps the latest magic-link token in KV.
    onMagicLink: (email, token) => env.KV.put(`spike:magic:${email}`, token),
  });
  // Today's model on D1: an after hook writing the audit event once the
  // action has run. x-spike-fail-after-hook makes it fail, to show what is
  // left behind without a surrounding transaction.
  const hooks = {
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/organization/create") return;
      if (ctx.headers?.get("x-spike-fail-after-hook"))
        throw new Error("spike: after hook failed writing the audit event");
    }),
  };
  if (variant === "drizzle")
    return betterAuth({
      ...base,
      hooks,
      database: drizzleAdapter(drizzle(db, { schema: drizzleSchema }), {
        provider: "sqlite",
        schema: drizzleSchema,
        transaction: true,
      }),
    });
  return betterAuth({
    ...base,
    hooks,
    database: db,
    ...(variant === "cookie"
      ? {
          session: {
            ...base.session,
            cookieCache: { enabled: true, maxAge: 5 * 60 },
          },
        }
      : {}),
    ...(variant === "kv"
      ? { secondaryStorage: kvStorage(env.KV), verification: { storeInDatabase: true } }
      : {}),
    ...(variant === "do" ? { secondaryStorage: doStorage(env) } : {}),
    ...(variant === "perreq-novalidate"
      ? { advanced: { database: { validateSchema: false } } }
      : {}),
  });
};

type Auth = ReturnType<typeof build>;
const cache = new Map<string, Auth>();
const authFor = (env: Env, variant: string) => {
  if (variant.startsWith("perreq")) return build(env, variant);
  let auth = cache.get(variant);
  if (!auth) cache.set(variant, (auth = build(env, variant)));
  return auth;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const errorBody = (error: unknown) => ({
  error: error instanceof Error ? error.message : String(error),
  status: (error as { status?: unknown })?.status,
  body: (error as { body?: unknown })?.body,
});

const spike = async (request: Request, env: Env, auth: Auth, path: string) => {
  const body = request.method === "POST" ? await request.json<any>() : {};
  switch (path) {
    case "/spike/magic-token":
      return json({
        token: await env.KV.get(`spike:magic:${new URL(request.url).searchParams.get("email")}`),
      });
    case "/spike/verify-api-key":
      return json(await auth.api.verifyApiKey({ body: { key: body.key } }));
    case "/spike/scim-token":
      return json(
        await auth.api.createSCIMManagedConnection({
          body: {
            creationRequestId: crypto.randomUUID(),
            provisioningDomainId: body.organizationId,
            actorId: body.actorId,
            scopes: ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"],
            expiresAt: new Date(Date.now() + 30 * 86400_000),
          } as any,
        }),
      );
    case "/spike/sql":
      return json(
        (await env.DB.prepare(body.sql).bind(...(body.params ?? [])).all()).results,
      );
    case "/spike/batch":
      return json(
        (
          await env.DB.batch(
            body.statements.map((s: { sql: string; params?: unknown[] }) =>
              env.DB.prepare(s.sql).bind(...(s.params ?? [])),
            ),
          )
        ).map((r) => r.results),
      );
    case "/spike/drizzle-tx": {
      // What drizzle-orm/d1 does when a transaction is requested.
      const { sql } = await import("drizzle-orm");
      const steps: unknown[] = [];
      try {
        await drizzle(countedD1(env.DB)).transaction(async (tx) => {
          steps.push(await tx.run(sql`select 1`));
        });
        return json({ ok: true, steps });
      } catch (error) {
        return json({ ok: false, error: String(error), cause: String((error as Error).cause ?? "") });
      }
    }
    case "/spike/raw-begin": {
      const out: Record<string, string> = {};
      for (const q of ["begin", "begin transaction", "savepoint sp1"]) {
        try {
          await env.DB.prepare(q).run();
          out[q] = "accepted";
        } catch (error) {
          out[q] = String(error);
        }
      }
      return json(out);
    }
    case "/spike/drain-audit": {
      const { drainOutbox } = await import("./outbox.ts");
      return json(await drainOutbox(env, body.failAfter));
    }
    case "/spike/noop":
      return json({});
    case "/spike/do-async-tx": {
      const stub = env.ORG_AUDIT.get(env.ORG_AUDIT.idFromName("probe-" + crypto.randomUUID()));
      return json(await (stub as any).asyncTransactionProbe());
    }
    case "/spike/audit-chain": {
      const stub = env.ORG_AUDIT.get(env.ORG_AUDIT.idFromName(body.organizationId));
      return json(await (stub as any).chain());
    }
  }
  return json({ error: "not found" }, 404);
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const variant = request.headers.get("x-variant") ?? "plain";
    const path = new URL(request.url).pathname;
    const store: Counter = { d1: 0, batches: 0, kv: 0, sql: [] };
    const response = await counter.run(store, async () => {
      try {
        const auth = authFor(env, variant);
        if (path.startsWith("/spike/")) return await spike(request, env, auth, path);
        if (path.startsWith("/api/auth/")) return await auth.handler(request);
        return json({ error: "not found" }, 404);
      } catch (error) {
        return json(errorBody(error), 500);
      }
    });
    const out = new Response(response.body, response);
    out.headers.set("x-d1-queries", String(store.d1));
    out.headers.set("x-d1-batches", String(store.batches));
    out.headers.set("x-kv-ops", String(store.kv));
    if (request.headers.get("x-debug-sql"))
      out.headers.set("x-d1-sql", JSON.stringify(store.sql).slice(0, 6000));
    return out;
  },
} satisfies ExportedHandler<Env>;
