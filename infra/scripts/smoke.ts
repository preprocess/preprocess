// End-to-end check of a deployed stage, run on staging before production (and
// usable on any stage). OUTPUTS is the JSON scripts/stage.ts printed.
//
// 1. The API answers its health check and the app serves its sign-in page.
//    The API's paths on the app's origin (/v1, /api/auth) are answered by the
//    API Worker itself through Workers routes when the app has its own domain,
//    or forwarded by the app on workers.dev, as the stage's configuration
//    says (infra/src/stages.ts apiRoutesOnApp). Either way they carry
//    X-Robots-Tag, a CORS preflight gets the API's exact answer, a
//    signed-out WebSocket upgrade to the sync socket gets the API's 401, and
//    the address the API's rate limits key on is this machine's own, as
//    Cloudflare's edge saw it.
// 2. Auth round trip through the app's origin: sign in as the stage's smoke-test user, signing up on the
//    first run, then read the session back.
// 3. In the smoke-test organization, deploy a stub agent (smoke-agent/agent.ts) and
//    run one case on it to completion.
// 4. The case's reply is the model stub's fixture answer (apps/model-stub,
//    fixtures/chat.json): staging and previews call no real model provider
//    (src/stages.ts callsRealModels), and a reply from anything else fails.
//    MODELS=real, set by a hand-started real_models deploy, skips this.
//
// With SMOKE=sandbox, step 3 deploys smoke-agent/sandbox.ts instead, whose case
// runs one command in a small sandbox. Once the sandbox's interval closes, it
// prints the container's start and stop from the case's run log next to the
// interval the API timed and billed, and writes that table to the GitHub job
// summary when there is one.
//
// With SMOKE=layer, step 3 deploys smoke-agent/layer.ts, whose sandbox has a
// custom environment (one apt package and one file). It waits for the layer
// to build, runs a case whose first command uses both, and reports the
// layer's size, how long the deploy took to become ready, how long the mount
// took (from the run log), and whether the command saw the package and file.
//
// With SMOKE=post-deploy (pnpm smoke:post-deploy), it runs step 1's checks of
// the API's paths on the app's origin and the signed-out auth flows, and
// nothing else: no sign-in, no case, no secrets. It is for production after a
// deploy, which has no smoke-test user; OUTPUTS needs only the app's URL,
// e.g. OUTPUTS='{"app":"https://app.preprocess.com"}'.
//
// The user is reused across runs. Sign-in is by emailed link, and the smoke
// test has no mailbox: for its address only, the API derives the link's token
// from the stage's BETTER_AUTH_SECRET and the current minute, so the token is
// never stored here and differs per stage (apps/api/src/auth.ts). The API
// mails nothing for that address, so each run sends no email.

import { createHmac, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import path from "node:path";

import { buildSync } from "esbuild";

const { app, api } = JSON.parse(process.env.OUTPUTS ?? "{}") as {
  app?: string;
  api?: string;
};
const mode = process.env.SMOKE ?? "";
if (!["", "sandbox", "layer", "post-deploy"].includes(mode))
  throw new Error(`SMOKE must be sandbox, layer or post-deploy, not ${mode}`);
if (mode === "post-deploy") {
  if (!app) throw new Error("OUTPUTS must carry the app's URL");
  await checkApiOnAppOrigin();
  await checkSignedOutAuth();
  console.log("post-deploy checks passed");
  process.exit(0);
}
if (!app || !api) throw new Error("OUTPUTS must carry app and api URLs");
const stage = process.env.STAGE ?? "staging";
const slug = mode ? `smoke-${mode}` : "smoke";
const authSecret = process.env.BETTER_AUTH_SECRET;
const emailFrom = process.env.EMAIL_FROM;
if (!authSecret || !emailFrom) {
  throw new Error("BETTER_AUTH_SECRET and EMAIL_FROM must be set");
}
const domain = /@([^>\s]+)>?\s*$/.exec(emailFrom)?.[1];
if (!domain) throw new Error("EMAIL_FROM has no address");
const email = `smoke-test+${stage}@${domain}`;
const tokenFor = (minute: number) =>
  createHmac("sha256", authSecret)
    .update(`smoke-test:${email}:${minute}`)
    .digest("hex");

// What the custom-environment case runs: the stub's sandbox-layer-smoke
// fixture (apps/model-stub/fixtures/chat.json) runs this exact command. The
// case's text names it too, so the step also works on a real model.
const LAYER_COMMAND = "tree --version; cat /opt/smoke/layer.txt";

// What the sandbox case runs: the container's own clock, now and when PID 1
// started (now minus how long PID 1 has run, from /proc/uptime and
// /proc/1/stat to the clock tick; /proc/stat's btime is whole seconds).
// The stub's sandbox-smoke fixture runs this exact command; the case's text
// names it too, so the step also works on a real model.
const SANDBOX_COMMAND =
  'read up _ < /proc/uptime; t=$(cut -d\' \' -f22 /proc/1/stat); hz=$(getconf CLK_TCK); now=$(date +%s%3N); s=$(awk -v n="$now" -v u="$up" -v t="$t" -v hz="$hz" \'BEGIN { printf "%d", n - (u - t / hz) * 1000 }\'); echo "sandbox ok now_ms=$now pid1_start_ms=$s"';

// How far a sandbox interval's billed time may be from its container's time.
const BILLING_TOLERANCE_MS = 50;

function fail(what: string): never {
  throw new Error(`smoke test failed: ${what}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Session cookies, kept as a browser would for the app's origin.
const cookies = new Map<string, string>();
const call = async <T = unknown>(
  method: string,
  pathname: string,
  body?: unknown,
) => {
  const response = await fetch(new URL(pathname, app), {
    method,
    redirect: "manual",
    headers: {
      origin: new URL(app).origin,
      ...(cookies.size && {
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      }),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  for (const header of response.headers.getSetCookie()) {
    const [pair = ""] = header.split(";");
    const at = pair.indexOf("=");
    if (at > 0) cookies.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const text = await response.text();
  console.log(`${method} ${pathname} -> ${response.status}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, text, body: json as T };
};

// 1. Health. A new workers.dev subdomain can take a while to answer, and the
// API's and the app's become reachable independently, so wait for both.
const signIn = new URL("/sign-in", app).href;
for (const [what, url] of [
  ["API health check", api],
  ["app's sign-in page", signIn],
] as const) {
  for (let attempt = 0; ; attempt++) {
    const status = await fetch(url)
      .then((r) => r.status)
      .catch(() => 0);
    if (status === 200) break;
    if (attempt > 30)
      fail(`${what} at ${url} never answered 200 (last: ${status})`);
    await sleep(2000);
  }
  console.log(`GET ${url} -> 200`);
}
const signInPage = await call("GET", "/sign-in");
if (signInPage.status !== 200 || !/<html/i.test(signInPage.text)) {
  fail("the app's sign-in page");
}
await checkApiOnAppOrigin();

// 2. Auth round trip.
const asked = await call("POST", "/api/auth/sign-in/magic-link", {
  email,
  callbackURL: "/",
});
if (asked.status !== 200) fail(`asking for a sign-in link: ${asked.text}`);
// The API minted the token in the minute it answered, or just before.
const minute = Math.floor(Date.now() / 60_000);
let session = { body: null } as Awaited<
  ReturnType<typeof call<{ user?: { id: string; email?: string } } | null>>
>;
for (const at of [minute, minute - 1]) {
  await call(
    "GET",
    `/api/auth/magic-link/verify?${new URLSearchParams({ token: tokenFor(at), callbackURL: "/" }).toString()}`,
  );
  session = await call("GET", "/api/auth/get-session");
  if (session.body?.user) break;
}
const user = session.body?.user;
if (!user || user.email !== email) fail("the session after sign-in");
const named = await call("POST", "/api/auth/update-user", {
  firstName: "Smoke",
  lastName: "Test",
});
if (named.status !== 200) fail(`naming the user: ${named.text}`);

// 3. A case on a freshly deployed stub agent.
const orgs = await call<{ id: string; slug: string }[]>(
  "GET",
  "/api/auth/organization/list",
);
let org = orgs.body?.find((o) => o.slug.startsWith("smoke-test-"))?.id;
if (!org) {
  const created = await call<{ id: string }>(
    "POST",
    "/api/auth/organization/create",
    {
      name: "Smoke test",
      slug: `smoke-test-${crypto.randomUUID().slice(0, 8)}`,
    },
  );
  org = created.body?.id ?? fail(`creating the organization: ${created.text}`);
}

const built = buildSync({
  entryPoints: [
    path.join(import.meta.dirname, `../smoke-agent/${mode || "agent"}.ts`),
  ],
  define: {
    __SMOKE_RUN__: JSON.stringify(
      process.env.GITHUB_RUN_ID ?? String(Date.now()),
    ),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  target: "es2023",
  conditions: ["workerd", "worker", "browser"],
  mainFields: ["module", "main"],
  external: ["cloudflare:*", "node:*"],
  logLevel: "warning",
});
type Deployment = {
  id: string;
  production: boolean;
  sandboxEnvironment: {
    status: "building" | "ready" | "failed";
    bytes?: number;
    error?: string;
    log?: string | null;
  } | null;
};
const deployStarted = Date.now();
let deployed = await call<Deployment>(
  "POST",
  `/v1/orgs/${org}/agents/${slug}/deployments`,
  {
    bundle: {
      mainModule: "agent.js",
      modules: { "agent.js": built.outputFiles[0]?.text ?? "" },
    },
    git: {
      branch: "main",
      commit: (process.env.GITHUB_SHA ?? "local").slice(0, 7),
    },
  },
);
if (deployed.status !== 201) fail(`deploying the agent: ${deployed.text}`);
// A custom environment builds after the deploy answers; the deployment
// promotes itself once it is ready.
for (let attempt = 0; mode === "layer"; attempt++) {
  const layer = deployed.body.sandboxEnvironment;
  if (!layer)
    fail(`the deployment has no custom environment: ${deployed.text}`);
  if (layer.status === "failed")
    fail(`the custom environment failed: ${layer.error}\n${layer.log ?? ""}`);
  if (layer.status === "ready") break;
  if (attempt > 360) fail("the custom environment never finished building");
  await sleep(2000);
  deployed = await call<Deployment>(
    "GET",
    `/v1/orgs/${org}/agents/${slug}/deployments/${deployed.body.id}`,
  );
  if (deployed.status !== 200) fail(`reading the deployment: ${deployed.text}`);
}
const readySeconds = (Date.now() - deployStarted) / 1000;
if (!deployed.body.production) {
  const promoted = await call(
    "POST",
    `/v1/orgs/${org}/agents/${slug}/deployments/${deployed.body.id}/promote`,
  );
  if (promoted.status !== 200) fail(`promoting the agent: ${promoted.text}`);
}

// Starting a case needs operator access, granted to a group the smoke-test
// user is in. Each call is idempotent, so later runs repeat it harmlessly.
const agent = await call<{ id: string }>(
  "GET",
  `/v1/orgs/${org}/agents/${slug}`,
);
if (agent.status !== 200) fail(`reading the agent: ${agent.text}`);
const groups = await call<{ id: string; slug: string }[]>(
  "GET",
  `/v1/orgs/${org}/groups`,
);
let group = groups.body?.find((g) => g.slug === "smoke-operators")?.id;
if (!group) {
  const created = await call<{ id: string }>("POST", `/v1/orgs/${org}/groups`, {
    name: "Smoke operators",
    slug: "smoke-operators",
  });
  group = created.body?.id ?? fail(`creating the group: ${created.text}`);
}
const member = await call(
  "PUT",
  `/v1/orgs/${org}/groups/${group}/members/${user.id}`,
);
if (member.status >= 300) fail(`joining the group: ${member.text}`);
const grant = await call(
  "PUT",
  `/v1/orgs/${org}/agents/${agent.body.id}/grants/${group}`,
  { access: "operator" },
);
if (grant.status !== 200) fail(`granting operator access: ${grant.text}`);

const started = await call<{ id: string }>("POST", `/v1/orgs/${org}/cases`, {
  agent: slug,
  text:
    mode === "sandbox"
      ? `Smoke test of the sandbox on ${stage}. Run exactly this command with sandbox_exec, once, and reply with only its output, verbatim: ${SANDBOX_COMMAND}`
      : mode === "layer"
        ? `Smoke test of a custom environment on ${stage}. Run exactly this command with sandbox_exec, once, and reply with only its output, verbatim: ${LAYER_COMMAND}`
        : `Smoke test of ${stage}.`,
});
if (started.status !== 202) fail(`starting the case: ${started.text}`);
for (let attempt = 0; ; attempt++) {
  const state = await call<{ status: string }>(
    "GET",
    `/v1/orgs/${org}/cases/${started.body.id}`,
  );
  const status = state.body?.status;
  if (status === "completed") break;
  if (status === "failed" || status === "cancelled" || status === "halted") {
    fail(`the case ended ${status}: ${state.text}`);
  }
  if (attempt > 90) fail(`the case never completed (last: ${state.text})`);
  await sleep(2000);
}

// The stub's fixture answers (apps/model-stub/fixtures/chat.json): "smoke"
// for the plain case, sandbox-smoke and sandbox-layer-smoke for the others.
const stubReply = mode
  ? "The sandbox said: "
  : "Stub model: the deployment works.";
const answered = await call<{ thread: { kind: string; text: string }[] }>(
  "GET",
  `/v1/orgs/${org}/cases/${started.body.id}/room`,
);
const agentReply = (answered.body?.thread ?? [])
  .filter((m) => m.kind === "agent")
  .map((m) => m.text)
  .join("\n");
if (process.env.MODELS === "real")
  console.log("models: real providers (MODELS=real), stub check skipped");
else if (!agentReply.includes(stubReply))
  fail(
    `the case was not answered by the model stub, so ${stage} may be calling a real model provider. Expected "${stubReply}", got: ${agentReply.slice(0, 300) || "(no reply)"}`,
  );
else console.log(`models: the stub answered the case (${stubReply.trim()})`);

if (mode === "sandbox") await measureSandbox(org, started.body.id);
if (mode === "layer")
  await reportLayer(
    org,
    started.body.id,
    deployed.body.id,
    deployed.body.sandboxEnvironment?.bytes ?? 0,
    readySeconds,
  );
console.log("smoke test passed");

// The API's paths on the app's origin. With its own domain the app is never
// in their path, so their answers must not carry the app's Preprocess-Via
// mark; on workers.dev the app forwards them and marks every one.
function expectHeaders(what: string, headers: Headers) {
  const routed = !new URL(app!).hostname.endsWith(".workers.dev");
  if (headers.get("x-robots-tag") !== "noindex, nofollow")
    fail(`${what} has no X-Robots-Tag: noindex, nofollow`);
  if (headers.get("preprocess-via") !== (routed ? null : "app"))
    fail(
      routed
        ? `${what} went through the app, not the API's Workers route`
        : `${what} was not forwarded by the app`,
    );
}

async function checkApiOnAppOrigin() {
  const routed = !new URL(app!).hostname.endsWith(".workers.dev");

  // The address the API's rate limits key on (Preprocess-Debug:
  // client-address) must be the one Cloudflare's edge saw for this machine on
  // the same host. The two requests can leave over different address
  // families, so a mismatch across families is tried again.
  const edgeAddress = async () => {
    const trace = await fetch(new URL("/cdn-cgi/trace", app)).then((r) =>
      r.text(),
    );
    return /^ip=(.+)$/m.exec(trace)?.[1]?.trim();
  };
  for (const pathname of ["/api/auth/get-session", "/v1/orgs/x/agents"]) {
    for (let attempt = 0; ; attempt++) {
      const seen = await edgeAddress();
      const response = await fetch(new URL(pathname, app), {
        redirect: "manual",
        headers: { "preprocess-debug": "client-address" },
      });
      console.log(`GET ${pathname} -> ${response.status}`);
      expectHeaders(`GET ${pathname}`, response.headers);
      const keyed = response.headers.get("preprocess-client-address");
      if (seen && keyed === seen) {
        console.log(
          `${pathname}: the rate limits key on this client's address`,
        );
        break;
      }
      const families = [seen, keyed].map((a) => (a?.includes(":") ? 6 : 4));
      if (attempt < 3 && seen && keyed && families[0] !== families[1]) continue;
      fail(
        `on ${pathname} the API keys its rate limits on ${keyed ?? "nothing"}, but the edge saw this client as ${seen ?? "nothing"}`,
      );
    }
  }

  // The API's preflight answer (hono/cors defaults), exactly as it was when
  // the app forwarded every preflight.
  for (const [pathname, requested] of [
    ["/v1/orgs/x/agents", "content-type,authorization"],
    ["/api/auth/sign-in/social", "content-type"],
  ] as const) {
    const response = await fetch(new URL(pathname, app), {
      method: "OPTIONS",
      headers: {
        origin: "https://example.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": requested,
      },
    });
    console.log(`OPTIONS ${pathname} -> ${response.status}`);
    const expected = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,HEAD,PUT,POST,DELETE,PATCH",
      "access-control-allow-headers": requested,
      vary: "Access-Control-Request-Headers",
    };
    const got = Object.fromEntries(
      Object.keys(expected).map((name) => [name, response.headers.get(name)]),
    );
    if (
      response.status !== 204 ||
      JSON.stringify(got) !== JSON.stringify(expected)
    )
      fail(
        `the preflight for ${pathname} changed: ${response.status} ${JSON.stringify(got)}`,
      );
    expectHeaders(`OPTIONS ${pathname}`, response.headers);
  }

  // fetch refuses an Upgrade header, so the upgrade goes over node:https.
  const upgrade = await new Promise<{
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    const request = httpsRequest(new URL("/v1/orgs/x/sync", app), {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
      },
    });
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: "",
      });
    });
    request.on("response", (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body,
        }),
      );
    });
    request.on("error", reject);
    request.end();
  });
  console.log(`GET /v1/orgs/x/sync (upgrade) -> ${upgrade.status}`);
  if (upgrade.status !== 401 || !upgrade.body.includes('"Sign in first."'))
    fail(
      `a signed-out sync upgrade got ${upgrade.status} ${upgrade.body.slice(0, 200)}, not the API's 401`,
    );
  expectHeaders(
    "the sync upgrade's 401",
    new Headers(
      Object.entries(upgrade.headers).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, String(value)] as [string, string]],
      ),
    ),
  );
  console.log(
    routed
      ? "the API's paths on the app's origin are served by its Workers routes"
      : "the app forwards the API's paths (workers.dev, no routes)",
  );
}

// Sign-in, sign-out and their callbacks with no session and no credential,
// answered exactly as when the app forwarded them (the PR's before capture):
// the same statuses, redirects and cookie attributes, on the app's origin.
async function checkSignedOutAuth() {
  const origin = new URL(app!).origin;
  const request = async (method: string, pathname: string, body?: unknown) => {
    const response = await fetch(new URL(pathname, app), {
      method,
      redirect: "manual",
      headers: {
        origin,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    console.log(`${method} ${pathname} -> ${response.status}`);
    expectHeaders(`${method} ${pathname}`, response.headers);
    return { response, text };
  };
  const cookieAttributes = "Path=/; HttpOnly; Secure; SameSite=Lax";
  const expectCookie = (
    what: string,
    response: Response,
    name: string,
    maxAge: string,
  ) => {
    const cookie = response.headers
      .getSetCookie()
      .find((c) => c.startsWith(`__Secure-better-auth.${name}=`));
    if (!cookie?.endsWith(`; Max-Age=${maxAge}; ${cookieAttributes}`))
      fail(`${what} set ${name} as ${cookie ?? "nothing"}`);
  };
  const expectRedirect = (what: string, response: Response, to: string) => {
    if (response.status !== 302 || response.headers.get("location") !== to)
      fail(
        `${what} answered ${response.status} to ${response.headers.get("location")}, not 302 to ${to}`,
      );
  };

  const session = await request("GET", "/api/auth/get-session");
  if (session.response.status !== 200 || session.text !== "null")
    fail(`a signed-out session read answered ${session.response.status}`);

  const signOut = await request("POST", "/api/auth/sign-out", {});
  if (signOut.response.status !== 200 || signOut.text !== '{"success":true}')
    fail(`sign-out answered ${signOut.response.status} ${signOut.text}`);
  for (const name of ["session_token", "session_data", "dont_remember"])
    expectCookie("sign-out", signOut.response, name, "0");

  // Only where Google sign-in is configured.
  const google = await request("POST", "/api/auth/sign-in/social", {
    provider: "google",
    callbackURL: "/",
  });
  if (google.response.status === 200) {
    const url = new URL((JSON.parse(google.text) as { url: string }).url);
    if (
      url.origin !== "https://accounts.google.com" ||
      url.searchParams.get("redirect_uri") !==
        `${origin}/api/auth/callback/google`
    )
      fail(
        `Google sign-in starts at ${url.origin} for ${url.searchParams.get("redirect_uri")}`,
      );
    expectCookie("Google sign-in", google.response, "state", "300");
  } else console.log("Google sign-in is not configured; its start is skipped");

  expectRedirect(
    "the OAuth callback with a bad state",
    (await request("GET", "/api/auth/callback/google?code=smoke&state=smoke"))
      .response,
    `${origin}/api/auth/error?error=state_mismatch`,
  );
  expectRedirect(
    "an SSO callback with a bad state",
    (
      await request(
        "GET",
        "/api/auth/sso/callback/smoke?code=smoke&state=smoke",
      )
    ).response,
    `${origin}/api/auth/error?error=state_mismatch`,
  );
  expectRedirect(
    "a sign-in link with a bad token",
    (
      await request(
        "GET",
        "/api/auth/magic-link/verify?token=smoke&callbackURL=%2F",
      )
    ).response,
    `${origin}/?error=INVALID_TOKEN`,
  );
  console.log("signed-out auth flows answer as before");
}

// The case's sandbox intervals as the API timed and billed them, beside the
// container's start and stop as its Durable Object logged them. A positive
// difference is container time the interval did not bill.
async function measureSandbox(org: string, caseId: string) {
  type Interval = {
    seq: number;
    size: string;
    startedAt: string;
    endedAt: string | null;
    endReason: string | null;
  };
  type Log = { kind: string; at: string; data: { containerAt?: string } };
  // The case's close destroys the sandbox; a lost interval closes within
  // about three minutes, at its last heartbeat.
  let intervals: Interval[] = [];
  for (let attempt = 0; ; attempt++) {
    const read = await call<{ intervals: Interval[] }>(
      "GET",
      `/v1/orgs/${org}/cases/${caseId}/sandbox`,
    );
    if (read.status !== 200) fail(`reading the sandbox time: ${read.text}`);
    intervals = read.body.intervals;
    if (intervals.length && intervals.every((i) => i.endedAt)) break;
    if (attempt > 120)
      fail(`the sandbox interval never closed (last: ${read.text})`);
    await sleep(2000);
  }
  // Run logs reach the store through a queue.
  let logs: Log[] = [];
  for (let attempt = 0; ; attempt++) {
    const read = await call<{ logs: Log[] }>(
      "GET",
      `/v1/orgs/${org}/cases/${caseId}/logs?limit=500`,
    );
    logs = (read.body?.logs ?? []).filter((l) => l.kind.startsWith("sandbox."));
    const stops = logs.filter((l) => l.kind === "sandbox.stop").length;
    if (stops >= intervals.length) break;
    if (attempt > 60) break;
    await sleep(5000);
  }
  const containerAt = (kind: string) =>
    logs
      .filter((l) => l.kind === kind)
      .map((l) => l.data.containerAt)
      .filter((at): at is string => !!at)
      .sort();
  const starts = containerAt("sandbox.start");
  const stops = containerAt("sandbox.stop");
  const ms = (at: string | null | undefined) => (at ? Date.parse(at) : NaN);
  const seconds = (n: number) =>
    Number.isNaN(n) ? "n/a" : (n / 1000).toFixed(3);
  const rows = intervals.map((interval, i) => {
    const start = starts[i];
    const stop = stops[i];
    const billed = ms(interval.endedAt) - ms(interval.startedAt);
    const ran = ms(stop) - ms(start);
    return [
      String(interval.seq),
      interval.size,
      start ?? "not logged",
      interval.startedAt,
      seconds(ms(interval.startedAt) - ms(start)),
      stop ?? "not logged",
      interval.endedAt ?? "open",
      seconds(ms(stop) - ms(interval.endedAt)),
      interval.endReason ?? "",
      seconds(ran),
      seconds(billed),
      seconds(ran - billed),
      Math.abs(ran - billed) <= BILLING_TOLERANCE_MS ? "PASS" : "FAIL",
    ];
  });
  const consistent = rows.every((row) => row.at(-1) === "PASS");

  // An independent reference from inside the container (SANDBOX_COMMAND):
  // PID 1's start, and the command's own time, a lower bound for the stop.
  // Both are the container's clock.
  const room = await call<{ thread: { kind: string; text: string }[] }>(
    "GET",
    `/v1/orgs/${org}/cases/${caseId}/room`,
  );
  const reply = (room.body?.thread ?? [])
    .filter((m) => m.kind === "agent")
    .map((m) => m.text)
    .join("\n");
  const printed = (name: string) =>
    Number(new RegExp(`${name}=(\\d+)`).exec(reply)?.[1] ?? NaN);
  const pid1Start = printed("pid1_start_ms");
  const lastCommand = printed("now_ms");
  const first = intervals[0];
  const startedAt = ms(first?.startedAt);
  const endedAt = ms(first?.endedAt);
  const startCheck = startedAt <= pid1Start;
  const stopCheck = endedAt >= lastCommand;
  const iso = (n: number) =>
    Number.isNaN(n) ? "not printed" : new Date(n).toISOString();
  const skew =
    lastCommand < startedAt
      ? `The container's clock is behind ours by at least ${seconds(startedAt - lastCommand)} s: its command ran before the interval started.`
      : lastCommand > endedAt
        ? `The container's clock is ahead of ours by at least ${seconds(lastCommand - endedAt)} s, or the interval ended early: its command ran after the interval ended.`
        : pid1Start < startedAt
          ? `PID 1 started ${seconds(startedAt - pid1Start)} s before the start was requested: either the container's clock is behind ours or the interval started late.`
          : "No skew visible: the container's times fall inside the interval.";
  const independent = [
    [
      "PID 1 start (container)",
      "started_at",
      "Billed before PID 1 (s)",
      "Start check",
      "Last command (container)",
      "ended_at",
      "Billed after last command (s)",
      "Stop check",
    ],
    Array(8).fill("---"),
    [
      iso(pid1Start),
      first?.startedAt ?? "n/a",
      seconds(pid1Start - startedAt),
      startCheck ? "PASS" : "FAIL",
      iso(lastCommand),
      first?.endedAt ?? "open",
      seconds(endedAt - lastCommand),
      stopCheck ? "PASS" : "FAIL",
    ],
  ]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
  const passed = consistent && startCheck && stopCheck;
  const header = [
    "Interval",
    "Size",
    "Container start (log)",
    "started_at",
    "Start lag (s)",
    "Container stop (log)",
    "ended_at",
    "Stop gap (s)",
    "End",
    "Container (s)",
    "Billed (s)",
    "Under-billed (s)",
    `Within ${BILLING_TOLERANCE_MS} ms`,
  ];
  const table = [header, header.map(() => "---"), ...rows]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
  const report = `### Sandbox time on ${stage}: ${passed ? "PASS" : "FAIL"}\n\nCase \`${caseId}\`.\n\n**Against the sandbox's start and stop log events** (${consistent ? "PASS" : "FAIL"}): every interval must bill within ${BILLING_TOLERANCE_MS} ms of the time between them. Under-billed is container time minus billed time; negative means the interval billed more than the container ran.\n\n${table}\n\n**Against the container's own clock** (${startCheck && stopCheck ? "PASS" : "FAIL"}): billing must start no later than PID 1 started, and end no earlier than the last command inside the container ran.\n\n${independent}\n\n${skew}\n`;
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (!starts.length || !stops.length)
    fail("the sandbox's start and stop never reached the run log");
  if (!consistent)
    fail(
      `an interval billed more than ${BILLING_TOLERANCE_MS} ms off its container time`,
    );
  if (!startCheck || !stopCheck)
    fail(
      "the interval does not cover the container's own start and last command",
    );
}

// The custom environment as this run saw it: its size, the deploy's wait for
// the build, the mount the sandbox logged, and whether the case's first
// command found the package and the file the setup put there.
async function reportLayer(
  org: string,
  caseId: string,
  deploymentId: string,
  bytes: number,
  readySeconds: number,
) {
  type Log = {
    kind: string;
    data: { mountMs?: number; mountMode?: string; mountLog?: string };
  };
  let mount: Log["data"] | undefined;
  for (let attempt = 0; attempt <= 24; attempt++) {
    const read = await call<{ logs: Log[] }>(
      "GET",
      `/v1/orgs/${org}/cases/${caseId}/logs?limit=500`,
    );
    mount = (read.body?.logs ?? []).find(
      (l) => l.kind === "sandbox.mount",
    )?.data;
    if (mount) break;
    await sleep(5000);
  }
  const room = await call<{ thread: { kind: string; text: string }[] }>(
    "GET",
    `/v1/orgs/${org}/cases/${caseId}/room`,
  );
  if (room.status !== 200) fail(`reading the case room: ${room.text}`);
  const reply = (room.body.thread ?? [])
    .filter((m) => m.kind === "agent")
    .map((m) => m.text)
    .join("\n");
  const sawPackage = /tree v\d/.test(reply);
  const sawFile = reply.includes("layer file present");
  const mountMs = mount?.mountMs;
  const header = [
    "Deployment",
    "Layer (KB)",
    "Deploy to ready (s)",
    "Mount (s)",
    "Mode",
    "Package (tree)",
    "File",
  ];
  const row = [
    `\`${deploymentId}\``,
    (bytes / 1024).toFixed(1),
    readySeconds.toFixed(1),
    mountMs === undefined ? "not logged" : (mountMs / 1000).toFixed(3),
    mount?.mountMode ?? "not logged",
    sawPackage ? "found" : "missing",
    sawFile ? "found" : "missing",
  ];
  const table = [header, header.map(() => "---"), row]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n");
  const report = `### Custom environment on ${stage}\n\nCase \`${caseId}\`. Deploy to ready is the deploy request to the layer's build finishing, polled every 2 s. Mount is R2 download plus mount, as the sandbox logged it.\n\n${table}\n\nWhat mount.sh printed:\n\n\`\`\`\n${mount?.mountLog?.trim() || "(nothing logged)"}\n\`\`\`\n\nThe agent's reply, with the command's output:\n\n\`\`\`\n${reply.trim().slice(0, 2000) || "(no reply)"}\n\`\`\`\n`;
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (mountMs === undefined) fail("the mount never reached the run log");
  if (!sawPackage || !sawFile)
    fail("the case's command did not see the custom environment");
}
