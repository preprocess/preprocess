# E2B Embed: API URL, missing features, egress

Research only. No sign-ups, no keys, no code changes, no PRs, Embed not run.

Pinned sources:
- Alchemy `434de608` (repo at `~/.capy/work/aar/repo`, package `@alchemy.run/e2b`)
- E2B `0f14e0a` (`~/.capy/work/aar/e2b/E2B`, js-sdk 2.67.1)
- e2b-dev/runtime `6820fbe` (`~/.capy/work/aar/e2b/runtime`, includes `embed/`)
- `@distilled.cloud/e2b` 1.0.0-rc.23 (`~/.capy/work/aar/spike/node_modules`)

Anything not confirmed from source or docs is marked **unverified**. Full list at the end.

## Q1: Can the SDKs and Alchemy point at a self-hosted Embed?

**Short answer:** The e2b SDK can, with env vars. Embed documents exactly that route, and it is plain HTTP. Alchemy cannot use that route: it ignores the URL variables and always builds `https://api.<domain>`. Alchemy works only if a TLS gateway serves `api.<domain>` and `*.<domain>` in front of Embed. That gateway is **unverified**.

**e2b SDK settings.** The SDK reads four env vars: `E2B_API_KEY`, `E2B_DOMAIN` (default `e2b.app`), `E2B_API_URL` and `E2B_SANDBOX_URL` (`packages/js-sdk/src/connectionConfig.ts`, static getters at ~538–550; constructor at ~493–498). Explicit options override them.

- Control plane: `apiUrl` is `opts.apiUrl`, then `E2B_API_URL`, then `https://api.<domain>` (or `http://localhost:3000` when `E2B_DEBUG=true`). It is used verbatim (connectionConfig.ts ~493–496).
- envd: if `E2B_SANDBOX_URL` is set, `getSandboxUrl` returns it verbatim (connectionConfig.ts ~562–566). Otherwise, with `E2B_DEBUG` it returns `http://localhost:49983`. Otherwise, if the domain is in `supportedDomains` (`e2b.app`, `e2b.dev`, and so on, line 8), it returns `https://sandbox.<domain>`. For any other domain it returns `https://49983-<sandboxId>.<domain>` (connectionConfig.ts ~568–581, `getHost` at ~599).
- Routing headers: the Sandbox constructor always sends `E2b-Sandbox-Id` and `E2b-Sandbox-Port` (`js-sdk/src/sandbox/index.ts` ~146–164). That is how header routing works when `E2B_SANDBOX_URL` names a single host.
- So with a custom domain and no `E2B_SANDBOX_URL`, the SDK always uses `https`. Plain HTTP requires the two URL variables.

**What Embed exports.** `compose/compose.yaml` ~589 renders `/run/e2b/sdk.env` with four exports: `E2B_API_KEY`, `E2B_API_URL=http://<host>:3000`, `E2B_SANDBOX_URL=http://<host>:3002`, and `E2B_DASHBOARD_URL=http://<host>:3001`. `compose/scripts/node/smoke.mjs:7` requires `E2B_API_URL`, `E2B_SANDBOX_URL` and `E2B_API_KEY`. Embed README:164 says "Plain HTTP. Embed answers over HTTP at the machine's own address, with no TLS of its own." Embed does not serve `api.<domain>` or `sandbox.<domain>`. `docs/REFERENCE.md` ~298–305 says `sandbox.get_host(port)` returns `{port}-{id}.e2b.app`, "which does not resolve here," and tells you to use header routing on `:3002`.

**Envd routing on Embed.** The client-proxy routes by header when the Host is `sandbox.<domain>`, `localhost`, or an IP. Otherwise it parses `<port>-<id>.<domain>` from the Host (`packages/shared/pkg/proxy/host.go` 17–51 and 101–). Embed's headers-only path on IP or localhost is therefore consistent with the SDK's behaviour.

**Alchemy (`@alchemy.run/e2b`, commit 434de608).**
- Env vars read: `E2B_DOMAIN` (`packages/e2b/src/AuthProvider.ts:191`, declared at ~489–491 as "E2B domain for self-hosted deployments"), plus `E2B_API_KEY`, `E2B_ACCESS_TOKEN`, `E2B_TEAM_ID`. `grep` finds no reference to `E2B_API_URL` or `E2B_SANDBOX_URL` anywhere in `packages/e2b/src` or `packages/ai/src`.
- The control-plane config is built as `apiBaseUrl: apiBaseUrlFor(creds.domain)` (`Credentials.ts:46`, `E2BBindings.ts:117`). `apiBaseUrlFor` is `https://api.${domain}` (`@distilled.cloud/e2b/src/credentials.ts:44`; `DEFAULT_DOMAIN = "e2b.app"` at line 38). So Alchemy always calls `https://api.<E2B_DOMAIN>`.
- envd: Alchemy builds envd through `sandboxConnection` (`internal/SandboxHandle.ts` imports it). The distilled `envdBaseUrlFor` returns `https://sandbox.<domain>` only for `e2b.app` (`SHARED_SANDBOX_HOST_DOMAINS`, credentials.ts line 180). For any other domain it returns `https://49983-<sandboxId>.<domain>` (credentials.ts ~215–221). There is no override.
- So for Alchemy, Embed needs a gateway that serves `https://api.<D>` (to `:3000`) and `https://49983-<id>.<D>` (to `:3002`) with the Host header preserved. `host.go:101` would then route by Host with no E2b headers. **Unverified:** this has not been built or run, and Embed's own docs do not describe it.
- `AIE2B.Sandboxes` (`alchemy.run-ai` `src/E2B/index.ts`, `SandboxesOptions` lines 11–18) has only `timeout` (default 600). It has no domain or URL option and inherits `@alchemy.run/e2b` credentials.
- `E2B.ApiKey` (`packages/e2b/src/ApiKey.ts`) uses `@distilled.cloud/e2b/api_keys`, which sends `POST /api-keys` (`services/api_keys.ts:166`). Per the distilled header comment (`credentials.ts` 1–16), key management takes a personal access token (`E2B_ACCESS_TOKEN` as Bearer, plus `E2B_TEAM_ID`), not the team key. **Unverified:** whether Embed accepts a bearer token on `POST /api-keys`; the code path is not traced.

**Embed API key.** The team key is per install. The seed generates it on first run (`compose.yaml` ~193–203; `packages/api/cmd/seed-local/main.go:25`). The key form is `e2b_` plus hex. Rotation happens only through the seed, and the old key works for up to 5 minutes (`compose/README.md` Known limitations ~465–495; `docs/REFERENCE.md` ~200–204). A fixed development team ID `0b8a3ded-4489-4722-afd1-1d82e64ec2d5` (`seed-local/main.go:37`) is used only when no key is set. That is a dev default and must not be used as a real credential.

## Q2: Features Embed lacks or limits versus E2B Cloud

**Framing.** Embed says it "runs the whole E2B stack, every feature included" and is "Same SDK, same API as E2B Cloud" (`embed/README.md` 8–13). The code and SDK docs below contradict that for BYOP and possibly for transforms and identity.

**Limits Embed states** (`embed/compose/README.md` 207–216): hugepage pool holds 8 sandboxes by default, 10 concurrent sandboxes per team, and a 1-hour sandbox lifetime (the API answers "400: Timeout cannot be greater than 1 hours"). Cloud's billing table (`docs.e2b.dev/billing.md`) gives Hobby 10 concurrent and 1 hour continuous runtime, Pro 100 concurrent and 24 hours. Pro's 24 hours is a cap on runtime without a pause, so the two are not strictly comparable.

**No LaunchDarkly in Embed.** Without an SDK key the feature-flag client uses an offline store and serves code defaults (`packages/shared/pkg/featureflags/client.go` ~181–192; unknown keys are served at the fallback, ~334). Embed sets env knobs for a few flags (`compose.yaml` ~316–413: `PAUSE_ADMISSION_DISK_HEADROOM_MIB`, `CREATE_MEMORY_REFUSAL`, `CREATE_HUGEPAGE_ADMISSION`, `PAUSE_REFUSAL_RESTORE`, `LOGS_READ_CONFIG`; `docs/REFERENCE.md` ~94).

**(a) Identity tokens (workload identity).**
- `SandboxIamTokensFlag` defaults to `env.IsDevelopment()` (`flags.go:611`). Embed's api sets `ENVIRONMENT: local` (`compose.yaml` 398), so the flag is on. The api gate is `sandbox_create.go:329`.
- Placeholder parsing exists (`shared/pkg/networktransform/placeholders.go`, `${e2b.identity.tokens.}`). I found no open-source code that mints identity tokens or resolves those placeholders. **Unverified:** whether Embed issues tokens at runtime. Treat identity as accepted config with no proven behaviour.
- Cloud docs: `docs.e2b.dev/iam/workload-identity.md`. Tier is not stated in the fetched part.

**(b) Pause and resume.**
- Pause with `PAUSE_REFUSAL_RESTORE=true` (`compose.yaml` 413): a refused pause answers 503 and the sandbox keeps running (Known limitations ~465–495).
- Paused retention: `packages/api` handler `sandbox_paused_ttl.go` (`PutSandboxesSandboxIDPausedRetention`, line 16) exists; I found no feature gate in it (grep). **Unverified** at runtime.
- Filesystem-only pause: the runtime has `FilesystemOnly` types (`packages/api` `types.go` 130–142). The SDK forbids combining `filesystem` with `autoResume` (`sandboxApi.ts` ~585–642). The gate `FilesystemOnlyCheckpointFlag` is at `flags.go` ~344, default not read. **Unverified** whether Embed enables it.
- Cloud docs for persistence and auto-resume were fetched but not recorded here.

**(c) Egress filtering.** Present in Embed's open-source path. `defaultEgressFactory` builds the real `tcpfirewall.New` (`packages/orchestrator/main.go` 54–63), not a no-op. Allow/deny validation is in `sandbox_create.go` 1048–1079. Details are in Q3.

**(d) Template builds.** The base template builds in a sandbox on the machine and pulls from Docker Hub (`docs/REFERENCE.md` ~295–305). The runtime has registry auth for AWS and GCP (`orchestrator/pkg/template/build/core/oci/auth`). **Unverified:** whether Embed exposes a configurable private registry. Embed's own note says "the registry the images are built" (`REFERENCE.md` ~352) without detail.

**(e) Lifecycle webhooks.** The runtime API spec has `/events/webhooks` (`spec/openapi.yml` 9949), plus `{webhookID}` (10013), deliveries (10107) and stats (10193). Handlers exist (`webhooks.go`, `webhooks_backend.go`, `sandbox_events.go`). I found no feature gate in them. **Unverified:** delivery to a destination from inside Embed, since egress rules apply to the same machine.

**BYOP (egress proxy): not supported in Embed.** `BYOPProxyEnabledFlag` defaults to true (`flags.go` ~576). But `admitEgressProxy` (`packages/orchestrator/pkg/server/sandboxes.go` 199–216) requires the sandbox factory's egress to implement `ValidateProxyEndpoint`. No type in the open-source tree implements that method (grep). So a create naming an egress proxy gets `Unimplemented: egress proxy is not supported by this orchestrator build`. The SDK doc agrees: BYOP is on Cloud and BYOC, and "deployments built from the open source e2b-dev/runtime repository, including E2B Embed … cannot tunnel sandbox egress" (`docs.e2b.dev/network/byop.md`, "Self-hosted deployments"; `sandboxApi.ts` ~330–335).

**Header transforms: accepted but not applied in the open-source build.**
- The gate `NetworkTransformRulesFlag` defaults to `env.IsDevelopment()` (`flags.go:572`), so it is on in Embed. The api validates rules in `sandbox_create.go` 1128–1133, 1216–1220 and 1270.
- Only `api/internal/handlers/sandbox_create.go` imports `networktransform`. The tcpfirewall and orchestrator contain no header-rewriting code (grep).
- `packages/api/CHANGELOG.md:268` lists "orchestrator-ee: resolve customer secrets for egress headers", which suggests the injection data path lives in an enterprise component not in this repo.
- `orchestrator/pkg/sandbox/guest_profile.go` ~90–110 refuses TLS-intercepting rules for a profile with `NoCABundle`.
- **Unverified at runtime.** Treat transforms and secrets injection as not available in Embed until someone runs a rule and checks the outbound headers.

## Q3: Egress options on Cloud and Embed

**Allow and deny semantics on Cloud** (`docs.e2b.dev/network/internet-access.md`):
- Default is outbound allowed. `allowOut` and `denyOut` take IPs, CIDRs, and domains. Domains are allowed only in `allowOut`, never in `denyOut`.
- Domain matching is on HTTP `Host` for port 80 and TLS SNI for port 443. Other ports use CIDR rules only. QUIC and HTTP/3 are not matched.
- Any domain in `allowOut` requires `denyOut: ['0.0.0.0/0']`, otherwise the API returns 400. Wildcards are `*` and `*.domain`.
- DNS: `8.8.8.8` is always allowed when a domain is present, and that allows all traffic to it, not only DNS. `dnsServers` takes up to 10 IPv4 addresses, and `[]` allows none (`sandboxApi.ts` ~348–372).

**Same rules on Embed.** The open-source engine is the same code. Priority is allow, then deny, then default allow (`packages/orchestrator/pkg/tcpfirewall/handlers.go` 176–232). Domains match on Host or SNI (52–61), and an allowed domain dials the hostname, not the sandbox's resolved IP (79–81). Redirects go port 80 to HTTP, 443 to TLS, and everything else to "other TCP" (`proxy.go` 58–64). Validation is in `sandbox_create.go` 1048–1079. The default nameserver is `8.8.8.8` (`shared/pkg/sandbox-network/firewall.go:19`), and `maxDNSServers` is 10 (`sandbox_create.go` 61–62). **Unverified:** whether Cloud's own filtering differs from this open-source engine; I compared docs to the open-source code, not to Cloud's runtime.

**BYOP protocol (Cloud and BYOC only).** The docs (`docs.e2b.dev/network/byop.md`) describe:
- A SOCKS5 proxy the customer runs. Nothing runs in the sandbox.
- TCP only. DNS and UDP leave directly and are still subject to allow and deny.
- Filtering happens before tunneling. Hostname destinations use remote DNS (SOCKS5 `ATYP=domain`).
- Egress fails closed if the proxy is unreachable or does not speak SOCKS5.
- The proxy address is `host:port`, with optional RFC 1929 username and password. A hostname that resolves to a private or internal range is rejected at create time.
- The proxy must be reachable from E2B's infrastructure.
- The SDK field is `network.egressProxy` (`sandboxApi.ts` ~330–335). The wire types are `SandboxEgressProxyConfig` and `SandboxEgressProxyTLSConfig` (`packages/api/internal/api/api.gen.go` 2154–2168). The TLS variant wraps the SOCKS5 connection to the proxy.

**Hosting a SOCKS5 proxy on Cloudflare.** Cloudflare Workers can open outbound TCP with `connect()` (`developers.cloudflare.com/workers/runtime-apis/tcp-sockets/`). Inbound raw TCP to a Worker is public beta through Spectrum, and an HTTP CONNECT to the Worker's URL does not invoke the TCP handler (`developers.cloudflare.com/workers/runtime-apis/handlers/connect/`). A SOCKS5 listener therefore cannot sit on a plain Worker URL. A Worker-hosted proxy would need Spectrum in front of it. **Unverified:** that this is workable for BYOP, and whether Worker egress addresses are stable enough for a static-IP allowlist.

**Embed and BYOP.** Not supported (see Q2). An egress proxy is rejected at create with `Unimplemented`. The SDK docs say the same.

**Header transforms and secrets by tier.** Secrets: the egress proxy injects values into matching outbound HTTPS requests outside the sandbox (`docs.e2b.dev/secrets.md`). Plan limits list 10 secrets per project on Hobby and 100 on Pro and Enterprise (`billing.md` plan table). The transform and identity tiers are not listed in the billing table or in the fetched pages. **Unverified:** which tier includes header transforms, secrets injection and workload identity. Embed has no working transform path in the open-source build (see Q2).

## Unverified list

1. The gateway for Alchemy (`https://api.<D>` and `https://49983-<id>.<D>` with Host preserved, to `:3000` and `:3002`). Not built or run.
2. Whether Embed accepts a bearer token on `POST /api-keys` (Alchemy's `E2B.ApiKey` path).
3. Whether the Embed create response returns a `domain` value, and therefore which domain the SDK uses when `E2B_DOMAIN` is unset.
4. Whether identity tokens and header transforms are applied anywhere in Embed. Open-source code shows validation and storage only. Enterprise component is not in this repo.
5. Default value of `FilesystemOnlyCheckpointFlag` (`flags.go` ~344), and whether Embed enables filesystem-only pause.
6. Paused retention and lifecycle webhooks: present in the open-source API and not gated in the handlers I read; runtime behaviour not tested.
7. Cloud tiers for transforms, identity, webhooks and filesystem-only pause. The billing table does not list them.
8. Whether Cloud's allow and deny engine matches the open-source `tcpfirewall` behaviour.
9. Whether a SOCKS5 proxy hosted on Cloudflare Workers (with Spectrum) is workable for BYOP, and whether Worker egress IPs are stable.
10. Embed's private registry support for template builds.
11. Not read in full: `docs.e2b.dev/sandbox/lifecycle-events-webhooks.md`, `persistence.md`, `auto-resume.md`, `network/custom-domain.md`; `embed/docs/REFERENCE.md` template section beyond ~305; the prior study at `/home/user/.capy/drive/project-preprocess-unified/handoffs/PRE-211/research/e2b-sandbox.md`, sections 7–8 on egress and self-hosting.
12. `embed/README.md` plain-HTTP passage (line 164) was read; any TLS-termination option beyond "no TLS of its own" was not searched for.
