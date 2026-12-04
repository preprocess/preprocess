import { CaseDO, type Command } from "./case.ts";
import { OrgDO } from "./org.ts";
import { type Env, canonical, json, sha256 } from "./shared.ts";

export { CaseDO, OrgDO };

type CreateBody = { agentId: string; title?: string; input?: unknown; source?: "api" | "app" | "mcp" | "schedule" };

async function createCase(env: Env, orgId: string, user: string, key: string, body: CreateBody) {
  const org = env.ORG.get(env.ORG.idFromName(orgId));
  const caseId = `case_${sha256(`${orgId}\n${key}`).slice(0, 24)}`;
  const auth = await org.authorizeStart(user, body.agentId, caseId);
  if (!auth.ok) return { status: auth.error === "case_deleted" ? 410 : 403, body: { error: auth.error } };
  return env.CASE.get(env.CASE.idFromName(caseId)).create({
    orgId, caseId, agentId: body.agentId, agentSlug: auth.agentSlug, deploymentId: auth.deploymentId,
    environment: "production", branch: null, title: body.title ?? null, input: body.input ?? null,
    source: body.source ?? "api", actor: { type: "person", id: user }, requestHash: sha256(canonical(body)),
  });
}

// The spike's API Worker. Authentication is a stand-in: the caller names
// itself in x-user. Better Auth's session and API key costs are measured
// separately (../auth) and add to every number here.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const p = url.pathname.split("/").filter(Boolean);
    const user = request.headers.get("x-user") ?? "";
    const actor = { type: "person" as const, id: user };
    try {
      if (p[0] === "ping") return new Response("ok");

      if (p[0] === "v1" && p[1] === "orgs" && p[2]) {
        const orgId = p[2];
        const org = env.ORG.get(env.ORG.idFromName(orgId));

        if (p[3] === "sync" && p.length === 4) {
          const headers = new Headers(request.headers);
          headers.set("x-user", user || (url.searchParams.get("user") ?? ""));
          return org.fetch(request.url, { headers });
        }

        // POST /v1/orgs/:org/cases — the idempotency key names the case's
        // object, so a retry reaches the object that already holds the case
        // and no shared idempotency table sits on the write path.
        if (p[3] === "cases" && p.length === 4 && request.method === "POST") {
          const body = (await request.json()) as CreateBody;
          const res = await createCase(env, orgId, user, request.headers.get("idempotency-key") ?? crypto.randomUUID(), body);
          return json(res.body, res.status);
        }

        if (p[3] === "cases" && p[4]) {
          const caseId = p[4];
          const stub = env.CASE.get(env.CASE.idFromName(caseId));
          if (p.length === 5 && request.method === "GET") {
            const agentId = await stub.agentId();
            if (!agentId) return json({ error: "no_such_case" }, 404);
            const auth = await org.authorizeCase(user, caseId, agentId);
            if (!auth.ok) return json({ error: "no_such_case" }, 404);
            return json(await stub.read());
          }
          if (p[5] === "commands" && request.method === "POST") {
            const cmd = (await request.json()) as Command;
            let auth = await org.authorizeCase(user, caseId);
            // The index may not have the case yet (its outbox is milliseconds
            // behind): ask the case for its agent and authorize by that.
            if (!auth.ok && auth.error === "unknown_case") {
              const agentId = await stub.agentId();
              if (agentId) auth = await org.authorizeCase(user, caseId, agentId);
            }
            if (!auth.ok) return json({ error: auth.error === "unknown_case" ? "no_such_case" : auth.error }, auth.error === "unknown_case" ? 404 : 403);
            const res = await stub.command(actor, cmd);
            return json(res.body, res.status);
          }
          // The runtime's own events (model turns, tool calls) commit in the
          // case object; in production the harness runs in that object.
          if (p[5] === "runtime" && request.method === "POST") {
            const e = (await request.json()) as { kind: string; bytes: number; sideEffects?: boolean; command?: Command };
            const res = e.command
              ? await stub.command({ type: "agent", id: "runtime" }, e.command)
              : await stub.runtime(e.kind, e.bytes, e.sideEffects);
            return json(res.body, res.status);
          }
          if (p.length === 5 && request.method === "DELETE") {
            const agentId = await stub.agentId();
            if (!agentId) return json({ error: "no_such_case" }, 404);
            const auth = await org.authorizeCase(user, caseId, agentId);
            if (!auth.ok || (auth.role !== "owner" && auth.role !== "admin")) return json({ error: "forbidden" }, 403);
            const res = await stub.destroy(actor);
            return json(res.body, res.status);
          }
        }
      }

      // Spike-only endpoints for the benchmarks.
      if (p[0] === "debug") {
        const body = request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {};
        if (p[1] === "orgs" && p[2]) {
          const org = env.ORG.get(env.ORG.idFromName(p[2]));
          switch (p[3]) {
            case "setup": return json(await org.setup(body as Parameters<OrgDO["setup"]>[0]));
            case "seed": return json(await org.seedIndex(body as Parameters<OrgDO["seedIndex"]>[0]));
            case "seed-audit": return json(await org.seedAudit(body as Parameters<OrgDO["seedAudit"]>[0]));
            case "stats": return json(await org.stats());
            case "access": return json(await org.changeAccess(body as Parameters<OrgDO["changeAccess"]>[0]));
            case "faults": return json(await org.setFaults(body as Parameters<OrgDO["setFaults"]>[0]));
            case "audit-events": return json(await org.auditEvents(Number(url.searchParams.get("after") ?? 0), Number(url.searchParams.get("limit") ?? 1000)));
            case "audit-batch": return json(await org.auditBatch(body.day as string, body.keyId as string, body.jwk as JsonWebKey));
            case "wipe": return json(await org.wipe());
            case "apply-prepare": return json(await org.prepareApplyBench(body.n as number, body.prefix as string, body.agents as string[]));
            case "apply-run": return json(await org.runApplyBench());
            // A burst of creates issued from inside workerd, so the dev
            // server's HTTP proxy and the Node client are out of the path.
            case "burst": {
              const o = body as { n: number; conc: number; prefix: string; agents: string[]; user: string };
              const lat: number[] = [];
              let next = 0;
              const t0 = Date.now();
              await Promise.all(Array.from({ length: o.conc }, async () => {
                for (;;) {
                  const k = next++;
                  if (k >= o.n) return;
                  const t = Date.now();
                  const r = await createCase(env, p[2]!, o.user, `${o.prefix}${k}`, { agentId: o.agents[k % o.agents.length]!, title: `Burst ${k}` });
                  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
                  lat.push(Date.now() - t);
                }
              }));
              lat.sort((a, b) => a - b);
              return json({ n: o.n, ms: Date.now() - t0, p50: lat[Math.floor(lat.length * 0.5)], p95: lat[Math.floor(lat.length * 0.95)] });
            }
            case "ping": return json(await org.ping());
          }
        }
        if (p[1] === "cases" && p[2]) {
          const stub = env.CASE.get(env.CASE.idFromName(p[2]));
          switch (p[3]) {
            case "seed": return json(await stub.seedProfile(body as Parameters<CaseDO["seedProfile"]>[0]));
            case "stats": return json(await stub.stats());
            case "faults": return json(await stub.setFaults(body as Parameters<CaseDO["setFaults"]>[0]));
            case "ping": return json(await stub.ping());
          }
        }
        if (p[1] === "r2") {
          const obj = await env.AUDIT.get(url.searchParams.get("key") ?? "");
          return obj ? new Response(obj.body) : json({ error: "not_found" }, 404);
        }
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      return json({ error: String(error) }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
