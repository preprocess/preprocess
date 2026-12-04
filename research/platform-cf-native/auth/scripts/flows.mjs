// End-to-end flows against `wrangler dev` (see README). Writes
// results/flows.json. Usage: node scripts/flows.mjs [baseUrl]
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.argv[2] ?? "http://127.0.0.1:8787";
const out = { startedAt: new Date().toISOString(), steps: [] };

const jar = () => new Map();
const cookieHeader = (j) => [...j].map(([k, v]) => `${k}=${v}`).join("; ");
const call = async (path, { method = "GET", body, jar: j, headers = {}, variant = "plain" } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: {
      "x-variant": variant,
      origin: "http://localhost:8787",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(j && j.size ? { cookie: cookieHeader(j) } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    if (j) j.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, authToken: res.headers.get("set-auth-token"), d1: Number(res.headers.get("x-d1-queries")), location: res.headers.get("location") };
};
const step = (name, r, ok, note) => {
  const entry = { name, ok: Boolean(ok), status: r?.status, d1Queries: r?.d1, note, response: r?.json };
  out.steps.push(entry);
  return r;
};
const sql = async (q, params = []) => (await call("/spike/sql", { method: "POST", body: { sql: q, params } })).json;

const run = Date.now().toString(36);
const signIn = async (email, variant = "plain") => {
  const j = jar();
  const send = await call("/api/auth/sign-in/magic-link", { method: "POST", body: { email, callbackURL: "/" }, jar: j, variant });
  const { token } = (await call(`/spike/magic-token?email=${encodeURIComponent(email)}`)).json;
  const verify = await call(`/api/auth/magic-link/verify?token=${token}&callbackURL=/`, { jar: j, variant });
  return { j, send, verify };
};

// 1. Sign-up by magic link (token captured in sendMagicLink, no mailbox).
const ownerEmail = `owner-${run}@example.test`;
const owner = await signIn(ownerEmail);
step("magic link sent", owner.send, owner.send.status === 200);
step("magic link verify -> new user + session (sign-up)", owner.verify, owner.verify.status === 302 && owner.j.has("better-auth.session_token"), `set-auth-token header ${owner.verify.authToken ? "present" : "absent"}`);
const bearerToken = owner.verify.authToken;
const me = step("get-session via cookie", await call("/api/auth/get-session", { jar: owner.j }), (r) => r);
const ownerId = me.json?.user?.id;
out.steps.at(-1).ok = Boolean(ownerId);
const viaBearer = step("get-session via bearer", await call("/api/auth/get-session", { headers: { authorization: `Bearer ${bearerToken}` } }), true);
out.steps.at(-1).ok = viaBearer.json?.user?.id === ownerId;
const userRow = (await sql('select "emailVerified", "createdAt", typeof("createdAt") t, "emailNotifications" from "user" where id = ?', [ownerId]))[0];
out.storedTypes = { user: userRow };

// 2. Organization.
const org = step("organization create", await call("/api/auth/organization/create", { method: "POST", body: { name: "Spike Org " + run, slug: "spike-" + run }, jar: owner.j }), true);
const orgId = org.json?.id;
out.steps.at(-1).ok = Boolean(orgId);
out.storedTypes.organization = (await sql('select "createdAt", typeof("createdAt") t, metadata from organization where id = ?', [orgId]))[0];

// 3. Member: invitation accepted by a second magic-link user.
const memberEmail = `member-${run}@example.test`;
const inv = step("invite member", await call("/api/auth/organization/invite-member", { method: "POST", body: { email: memberEmail, role: "member", organizationId: orgId }, jar: owner.j }), true);
out.steps.at(-1).ok = Boolean(inv.json?.id);
const member = await signIn(memberEmail);
const acc = step("accept invitation", await call("/api/auth/organization/accept-invitation", { method: "POST", body: { invitationId: inv.json?.id }, jar: member.j }), true);
out.steps.at(-1).ok = acc.status === 200;
const list = step("list members", await call(`/api/auth/organization/list-members?organizationId=${orgId}`, { jar: owner.j }), true);
out.steps.at(-1).ok = list.json?.members?.length === 2;

// 4. Organization API key.
const key = step("api key create (organization-referenced)", await call("/api/auth/api-key/create", { method: "POST", body: { name: "ci", organizationId: orgId, metadata: { purpose: "spike" } }, jar: owner.j }), true);
out.steps.at(-1).ok = key.json?.key?.startsWith("pp_") && key.json?.referenceId === orgId;
const verify = step("api key verify (auth.api.verifyApiKey)", await call("/spike/verify-api-key", { method: "POST", body: { key: key.json?.key } }), true);
out.steps.at(-1).ok = verify.json?.valid === true;
out.storedTypes.apikey = (await sql('select enabled, typeof(enabled) te, metadata, permissions, "createdAt", typeof("createdAt") t from apikey where id = ?', [key.json?.id]))[0];
out.apiKey = key.json?.key;

// 5. SSO provider (OIDC, dummy endpoints, no discovery).
const ssoReg = step("sso register (OIDC, skipDiscovery)", await call("/api/auth/sso/register", {
  method: "POST", jar: owner.j,
  body: {
    providerId: "spike-oidc-" + run, issuer: "https://idp.example.test", domain: "example.test", organizationId: orgId,
    oidcConfig: { clientId: "client", clientSecret: "dummy-not-a-secret", skipDiscovery: true,
      authorizationEndpoint: "https://idp.example.test/authorize", tokenEndpoint: "https://idp.example.test/token", jwksEndpoint: "https://idp.example.test/jwks" },
  },
}), true);
out.steps.at(-1).ok = ssoReg.status === 200;
out.storedTypes.ssoProvider = (await sql('select "domainVerified", typeof("domainVerified") t, enforced, jit, substr("oidcConfig", 1, 60) oidc from "ssoProvider" where "organizationId" = ?', [orgId]))[0];

// 6. Device authorization (the CLI login).
const code = step("device code", await call("/api/auth/device/code", { method: "POST", body: { client_id: "preprocess-cli" } }), true);
out.steps.at(-1).ok = Boolean(code.json?.user_code);
const claim = step("device verify page claims the code (GET /device)", await call(`/api/auth/device?user_code=${code.json?.user_code}`, { jar: owner.j }), true);
out.steps.at(-1).ok = claim.status < 400;
const approve = step("device approve", await call("/api/auth/device/approve", { method: "POST", body: { userCode: code.json?.user_code }, jar: owner.j }), true);
out.steps.at(-1).ok = approve.status === 200;
const tok = step("device token", await call("/api/auth/device/token", { method: "POST", body: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: code.json?.device_code, client_id: "preprocess-cli" } }), true);
out.steps.at(-1).ok = Boolean(tok.json?.access_token);

// 7. SCIM on the built-in D1 adapter (transaction: false).
const scimTok = step("SCIM token generate, D1 Kysely adapter", await call("/spike/scim-token", { method: "POST", body: { organizationId: orgId, actorId: ownerId } }), true);
out.steps.at(-1).ok = scimTok.status === 200;
const scimUser = step("SCIM create user, D1 Kysely adapter", await call("/api/auth/scim/v2/Users", {
  method: "POST", headers: { authorization: "Bearer scim-dummy", "content-type": "application/scim+json" },
  body: { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: `scim-${run}@example.test`, emails: [{ value: `scim-${run}@example.test`, primary: true }] },
}), true);
out.steps.at(-1).ok = scimUser.status === 201;
// 8. SCIM through drizzle-orm/d1 with transaction: true (passes the guard, then BEGIN).
const scimDrizzle = step("SCIM token generate, drizzle-orm/d1 transaction: true", await call("/spike/scim-token", { method: "POST", variant: "drizzle", body: { organizationId: orgId, actorId: ownerId } }), true);
out.steps.at(-1).ok = scimDrizzle.status === 200;
out.drizzleTx = (await call("/spike/drizzle-tx", { method: "POST", body: {} })).json;
out.rawBegin = (await call("/spike/raw-begin", { method: "POST", body: {} })).json;

// 9. Audit: what reaches the outbox, and what happens without a transaction.
out.audit = {};
out.audit.outboxAfterFlows = await sql("select action, target_type, actor_id from audit_outbox where organization_id = ? order by seq", [orgId]);
const drain1 = (await call("/spike/drain-audit", { method: "POST", body: { failAfter: true } })).json;
const drain2 = (await call("/spike/drain-audit", { method: "POST", body: {} })).json;
const chain = (await call("/spike/audit-chain", { method: "POST", body: { organizationId: orgId } })).json;
out.audit.drainCrashAfterAppend = drain1;
out.audit.drainRetry = drain2;
out.audit.orgChain = chain;
step("outbox -> org DO hash chain, at-least-once with a crash between append and mark", { status: 200, json: chain }, chain.valid && chain.length === out.audit.outboxAfterFlows.length);

// 9b. Outbox insert fails -> audited statement fails with it; but the
// multi-statement action is not atomic (organization without its owner).
await sql("insert into spike_fail (target_type) values ('member')");
const slug2 = "spike-fail-" + run;
const failed = await call("/api/auth/organization/create", { method: "POST", body: { name: "Half " + run, slug: slug2 }, jar: owner.j });
await sql("delete from spike_fail");
const orphan = (await sql("select id from organization where slug = ?", [slug2]))[0];
const orphanMembers = orphan ? (await sql("select count(*) n from member where organizationId = ?", [orphan.id]))[0].n : null;
const orphanOutbox = orphan ? await sql("select action from audit_outbox where organization_id = ?", [orphan.id]) : [];
out.audit.injectedMemberOutboxFailure = { status: failed.status, response: failed.json, organizationRowLeft: Boolean(orphan), memberRows: orphanMembers, outbox: orphanOutbox };
step("org create with member outbox insert failing", failed, failed.status >= 400 && orphan && orphanMembers === 0, "member insert rolled back with its outbox row; the organization insert before it stayed");

// 9c. After hook fails (the hook-based audit model): action already committed.
const slug3 = "spike-hook-" + run;
const hookFail = await call("/api/auth/organization/create", { method: "POST", body: { name: "Hook " + run, slug: slug3 }, jar: owner.j, headers: { "x-spike-fail-after-hook": "1" } });
const left = (await sql("select o.id, (select count(*) from member m where m.organizationId = o.id) members from organization o where slug = ?", [slug3]))[0];
out.audit.afterHookFailure = { status: hookFail.status, response: hookFail.json, rowsLeft: left ?? null };
step("org create with after hook throwing", hookFail, hookFail.status >= 400 && left && left.members === 1, "client sees an error, organization and owner membership are committed");

out.finishedAt = new Date().toISOString();
for (const s of out.steps)
  console.log(`${s.ok ? "PASS" : "FAIL"} ${s.name} [${s.status}] d1=${s.d1Queries}${s.note ? " - " + s.note : ""}${s.ok ? "" : " " + JSON.stringify(s.response).slice(0, 300)}`);
out.ids = { ownerId, orgId };
mkdirSync("results", { recursive: true });
writeFileSync("results/flows.json", JSON.stringify(out, null, 2));
