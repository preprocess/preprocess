# One contract for the API, SDK, CLI and MCP

Study for Chip, 2026-12-04. The spike lives in [spike/](spike/). Everything here
ran locally on one machine (2 vCPU AMD EPYC, 7 GB RAM, Node 24.22.3,
TypeScript 5.9.3, workerd from miniflare 4.20260730.0). No Cloudflare account,
production data, paid service or secret was used.

## Verdict

Write the public contract once, as an **oRPC contract (zod 4)** in its own
package. From it, generate the OpenAPI 3.1 document, the MCP tool list and the
CLI command table, and serve it from the API Worker with oRPC's handler.
Generate the public MIT SDK **from the OpenAPI document** with
`@hey-api/openapi-ts` and add a thin hand-written facade, rather than
shipping oRPC's own client.

In the proofs, oRPC matched Hono + zod-openapi on everything a caller sees
(document, validation, errors, MCP tools). It type-checked a 180-endpoint API
3.4× faster with 2.3× less memory, and its contract has no server framework
in it.

The central caveat: oRPC is a smaller project, and a 2.0 line is in beta
beside 1.x, so we should expect one major upgrade to follow. If we judge that
risk too high, Hono + zod-openapi is a close second. Effect HttpApi is not
ready for a public /v1: every module we'd use is marked unstable.

## What we write by hand and what we generate

| Hand-written (source of truth)                                                                  | Generated (checked in or built in CI)                                                       |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Contract: schemas, routes, errors, webhooks, and typed per-operation meta (`scope`, `actor`, `mcp`) | OpenAPI 3.1 document (docs site, SDK input, MCP descriptions)                                |
| Handlers: thin, each one authorizes from meta and calls the domain (Durable Object command or query) | SDK types and functions (hey-api output, no runtime dependency)                              |
| One error mapper (validation → `{error:{code,message}}`)                                         | MCP `tools/list` (name, title, annotations, input schema, scope), filtered per caller        |
| The MCP transport and the CLI shell (~60 lines each in the spike)                               | CLI commands and flags, from the same tool sources                                         |
| SDK facade: pagination iterator, long-running-operation poll helper, Idempotency-Key helper      | Reference tables for docs.preprocess.com, from the document                                |
| Prose docs and guides                                                                           | Webhook payload types (in the document's `webhooks`, then the SDK)                          |

Today `apps/api/src/mcp-server.ts` keeps a hand-maintained `TOOLS` table
(tool name → method and path, `destructive`, fallback text), and a test
checks that every entry exists in the document
(`apps/api/test/mcp-server.test.ts:106-114`). With typed meta on the
contract, that table goes away.

## Options × goals

"Same" means the contract stack does not decide the outcome; the backend
behind it does. Each rating cites the measurement or source it rests on.

| Goal | oRPC contract | Hono + zod-openapi | Effect HttpApi 4.2 | TypeSpec 1.18 | ts-rest | Stainless / Speakeasy |
|---|---|---|---|---|---|---|
| Speed (request path) | Warm p50 1.18 ms, first request 7.3 ms (local) | 0.83 ms, 5.9 ms | 1.11 ms, **14.8 ms** | No runtime; the server is whichever stack validates | Not run | SDK only |
| Speed (developer: type-check at 180 endpoints) | **1.16 s, 282 MB** | 3.97 s, 660 MB | 3.18 s, 443 MB | n/a | Not run | n/a |
| Multiplayer, deletion/retention, configurability | Same | Same | Same | Same | Same | Same |
| Tenant isolation | Same: `org` in the path plus a scope check from typed meta in one middleware | Same: meta as route config | Same: meta as typed annotations | Meta only as `x-` extensions | Not run | n/a |
| Audit | Typed operationId and scope at runtime in middleware | Route config at runtime | Typed annotations at runtime | Document only | Not run | n/a |
| Self-hosting | MIT, runs in the Worker | MIT | MIT | MIT compiler; no runtime | MIT | **Paid hosted services**; not evaluated |
| Agent-drivability (MCP) | 9 tools, identical to the others; in-process calls through the same middleware | 9 tools, from the document | 9 tools, via `HttpApi.reflect` | 9 tools, from the document | Not run | Not evaluated |
| SDK size (browser, gzip, 3 calls) | Own client 100.9 KiB; **hey-api from the document 4.1 KiB** | Same as oRPC via the document | Own client 153.5 KiB | Via the document | Not run | Not evaluated |
| Maintenance risk | Medium: one maintainer-led project, 2.0 beta beside 1.17.3 | Low–medium: Hono org, 1.x | **High**: all of `effect/http-api`, `ai/McpServer` and `cli/Command` are `@stability unstable` | Low (Microsoft), but the server emitter is 0.58.0-alpha.30 | **High**: no zod 4 support, last publish 2025-06-02 | Vendor lock-in and recurring cost |

## Measurements and method

Every stack implements the same 10 operations from [spike/SAMPLE.md](spike/SAMPLE.md):

- an idempotent create returning 202
- a person-only approval that must never become an MCP tool
- a long-running eval run with polling
- a deprecated field
- three webhooks
- one error shape

The handlers are stubs. All numbers are local and compare designs with each
other, not with production.

**Correctness (Miniflare, `node bench/smoke.ts`).** Hono, oRPC and Effect
each pass all 16 cases. These include a 400 for a bad enum, a bad slug and an
empty change list; a 403 for an approval made with an API key; a 403 for a
delete without its scope; and a 204 delete.

**Document vs server (`node bench/fidelity.ts`).**
- Hono and oRPC agree with their own servers on every check.
- Effect's document says request bodies are `additionalProperties: false`, but
  its server accepts unknown fields (202). Effect's JSON codec also makes
  every optional field nullable in both the document and the server.
- `redocly lint` (minimal config) finds all four documents valid. Warnings:
  Hono 17, oRPC 14, Effect 4, TypeSpec 0.

**MCP (`node mcp/gen.ts`, `node mcp/typespec-check.ts`).**
- Every stack produces the same 9 tools with the same annotations. In each,
  `approve_approval` is excluded and a `cases:read,cases:write` key sees 5
  tools.
- In-process oRPC calls go through the real middleware: an approval made with
  a key is rejected with "Only a person decides approvals."
- TypeSpec's operation ids come out namespaced (`_cases_create_case`), so we'd
  need `@operationId`.

**SDKs (`node dist/client-run.mjs` after bundling `client/run.ts`; `bench/client-bundle.ts`).**
Each SDK made the same three calls against the matching Worker. A clean
`tsc` over `client/type-checks.ts` proves every SDK rejects a bad enum, a
missing required field and an unknown response field at compile time.

| SDK | Browser bundle, min / gzip | What makes it up |
|---|---|---|
| openapi-fetch + openapi-typescript | 7.1 / 2.8 KiB | No generated runtime; calls by path string (`c.GET("/orgs/{org}/cases")`) |
| hey-api (generated functions) | 10.0 / 4.1 KiB | All of it is our generated code |
| oRPC client + contract | 473.8 / 100.9 KiB | zod 443 KiB of it (the contract carries its schemas) |
| Effect HttpApiClient + Promise wrapper | 463.2 / 153.5 KiB | effect 457 KiB |

**CLI (`node cli/run.ts`).** The CLI lists commands from the contract,
parses flags from each input schema and calls the Worker over HTTP. A key is
refused the approval; a person's token is allowed it. The Node bundle is
484 KiB min / 103 KiB gzip.

**Worker bundles (`node bench/bundle.ts`, min / gzip).** Baseline (hand
routing, no validation) 2.4 / 1.3 KiB, Hono 509.1 / 112.3, oRPC 512.4 / 112.3,
Effect 542.7 / 179.1.

**Latency (`node bench/latency.ts`).** Method:
- "First request": 5 new Miniflare instances per stack, timing the first
  getCase after `ready`.
- Warm: 2,000 sequential getCase requests.
- Burst: 10,000 createCase requests, 50 in flight.

| Stack | First request p50 (5 runs) | Warm p50 / p95 | Burst rate, p50 / p95 | Module import in Node (5 runs) |
|---|---|---|---|---|
| baseline | 6.7 ms | 0.91 / 1.44 ms | 1,824/s, 23.2 / 47.3 ms | 2.9–4.8 ms |
| hono | 5.9 ms | 0.83 / 1.41 ms | 1,824/s, 22.0 / 56.8 ms | 34.5–39.7 ms |
| orpc | 7.3 ms | 1.18 / 1.91 ms | 1,722/s, 21.8 / 61.1 ms | 32.7–42.6 ms |
| effect | 14.8 ms | 1.11 / 2.00 ms | 1,594/s, 21.8 / 69.7 ms | 63.5–81.9 ms |

Miniflare's loopback dominates the warm and burst numbers: the baseline Worker
does no work and is no faster. The 10,000-creates shape is therefore limited
by the harness, not the stack. Treat those two columns as "no stack adds
meaningful per-request cost". The first-request and import columns are the
real differences.

**Type-check cost at scale (`node bench/scale-gen.ts 18 && node bench/scale-check.ts`).**
The 10 sample operations were copied 18 times, giving 180 endpoints (the API
has 178 `createRoute` calls across 32 files in `apps/api/src`). Each copy has
its own schemas and handlers. For oRPC and Effect, a typed client touches
every copy. Results are the median of 3 runs of `tsc --extendedDiagnostics`:

| Stack | Check time | Memory | Instantiations | Types |
|---|---|---|---|---|
| oRPC | 1.16 s | 282 MB | 324,536 | 52,390 |
| Effect | 3.18 s | 443 MB | 792,741 | 90,119 |
| Hono + zod-openapi | 3.97 s | 660 MB | 1,336,132 | 532,537 |

For reference, the whole of today's `apps/api` (routes, database code and
the rest) checks in 9.90 s with 1.1 GB and 2,292,547 instantiations (one run).
I did not measure how much of that comes from the routes.

## What each stack needed to pass, and what that says

- **oRPC 1.17.3.**
  - `@orpc/zod` copies only `title`, `description` and `examples` from zod's
    metadata (`@orpc/zod@1.17.3 dist/zod4/index.mjs:653-659`), so
    `deprecated` needs `JSON_SCHEMA_REGISTRY.add` (`spike/orpc/contract.ts:63`).
  - Our error body needs `customErrorResponseBodyEncoder`.
  - Its client then needs the matching decoder: without it, the CLI printed a
    generic "Bad Request" instead of our message.
  - Detailed input forces callers to pass `headers: {}` when every header is
    optional.
  - Webhooks are added to the document by our own code (`spike/orpc/openapi.ts`).
- **Hono + zod-openapi 1.6.3.**
  - Webhooks must be registered on the root registry; on a sub-app they came
    out as paths under `/orgs/{org}/`.
  - Typed meta needs a small wrapper (`spike/hono/worker.ts:98`).
- **Effect 4.2.0.** Three fixes were needed before it passed:
  1. A request that fails decoding gets an **empty** 400 by design
     (`effect@4.2.0 src/http-api/HttpApiError.ts:26` and `:720-724`). A
     global middleware maps it to our body (`spike/effect/worker.ts`).
  2. `Schema.isPattern` emits `pattern` into OpenAPI only for regexes with
     the `u` flag (`src/Schema.ts:6948-6950`). Without it, the document
     silently lost the slug rule that the server still enforced.
  3. HttpApi picks an error's status from the first error schema that encodes
     it. With two same-shaped error bodies, a 403 went out as a 400 until each
     body got its own `code` literal.

  Also:
  - Its client types request bodies by the decoded type, so callers must pass
    defaulted fields (`files: []`).
  - `deprecated` needs an `OpenApi.Transform`.
  - effect/ai's McpServer has per-caller `visibility` and, since 4.2.0, a
    `toolSource`, but no bridge from HttpApi, so we'd write the walk
    (`spike/mcp/from-effect.ts`).
  - Every one of these modules is `@stability unstable`.
- **openapi-typescript 7.13.0.** By default (`defaultNonNullable`), a field
  with a default becomes required in request bodies. Generate with
  `--default-non-nullable false`.
- **TypeSpec 1.18.0.** It produced the cleanest document (0 lint warnings,
  native `#deprecated`, `pattern` and `default`), and the MCP derivation
  works on it unchanged. But it is a second language with no runtime:
  - Server validation would come from the document.
  - Typed meta would need a TypeSpec library written in JS; I used
    `@extension`.
  - The JS server emitter is 0.58.0-alpha.30.
- **ts-rest.** Not built. `@ts-rest/open-api@3.52.1` needs zod ^3.22.3 and
  fails to install with zod 4 (ERESOLVE). The latest stable is 3.52.1 and the
  last publish was 3.53.0-rc.1 on 2025-06-02.
- **Alchemy Domain 2.0.0-beta.88.** Domain derives MCP tools
  (`DomainAi.toToolkit`) and a CLI (`toCli`) from a Domain Api, and
  `toHttpApi` gives an Effect HttpApi plus OpenAPI. Its own docs call
  `toHttpApi` "a convenience for internal tools" and say: for a public or
  partner API, "write your own `HttpApi` with its own response schemas".
  Domain's MCP marks every command destructive and every read read-only, so
  `create_case` would be advertised as destructive.

  For our public surfaces, Domain therefore reduces to Effect HttpApi (above),
  with MCP and CLI declared from a second contract. This says nothing about
  Domain as the backend model for cases. As the earlier review noted, its
  views shouldn't be judged by putting a whole org's case list in one view.

## Product gains

- **One place to change an operation.** Today an MCP tool is a route plus a
  `TOOLS` entry; a CLI command is hand-written `fetch` code
  (`packages/cli/src/cases.ts`). With the contract, adding an operation
  updates the document, SDK, MCP tool, CLI command and docs table in one
  change. Removing it is a type error everywhere it's used.
- **Approvals stay with people by construction.** `actor: "person"` on the
  contract removes the operation from every MCP tool list and is enforced by
  the same middleware for every caller, not only on the MCP route.
- **Smaller, faster SDK.** The generated client is 4.1 KiB gzip with no runtime
  dependency, against 100+ KiB for either contract library's own client.
- **Faster editor and CI.** About 1.2 s instead of about 4 s of type-checking
  per 180 endpoints in the spike. This matters with 178 routes and growing.
- **Deprecation per CONTRIBUTING.md.** The policy (`CONTRIBUTING.md:17-21`)
  says to mark it deprecated in the OpenAPI schema and keep it 12 months. With
  the contract, the flag is a contract field that flows to the SDK (JSDoc
  `@deprecated`) and the docs.

## Risks

- **oRPC maintenance.**
  - The 2.0.0-beta.54 line runs beside 1.17.3 (npm dist-tags, read
    2026-12-04), so we should plan for one major upgrade.
  - Mitigation: the public SDK does not depend on oRPC (it is generated from
    the document), so an oRPC upgrade never reaches customers.
- **Thin facade discipline.** If the hand-written SDK facade grows business
  logic, it drifts from the contract. Keep it to pagination, polling and
  idempotency helpers.
- **Document fidelity is not automatic.** Effect showed that a document and
  its server can disagree. Keep `bench/fidelity.ts`-style checks and the
  smoke test as CI tests for the real API.
- **MCP and idempotency.** The derived `create_case` tool is marked
  idempotent, but MCP tool inputs skip headers, so an agent cannot send an
  `Idempotency-Key` today. See the open questions.

## Fit with the rest of the design

- **Durable Object command handlers behind a thin API Worker.** A contract
  handler would authorize from meta, then call the Durable Object's RPC method
  with the already-validated input, and the zod types can be shared with the
  command types. **Unverified:** the spike has no Durable Object.
- **Idempotency.** The `Idempotency-Key` header is declared in the contract
  for all stacks. Its semantics stay in server code (`apps/api/src/idempotency.ts`).
- **Webhooks.** These are documented in OpenAPI 3.1 `webhooks` in every stack
  (oRPC through our generator code), so the SDK gets payload types.
- **Docs.** `apps/api/scripts/openapi.ts` already writes the document for the
  docs site. Reference tables generated from it match the SDK by construction,
  which meets the docs standard's "typed tables checked against SDK source".
- **Effect.** If the backend moves to Effect later, an oRPC handler can run an
  Effect program. The contract does not need to be Effect to call Effect code.

## Open questions

1. Should MCP calls to idempotent creates carry an idempotency key, and where
   would it come from? This is product behaviour, so it needs your call; I
   have not invented one.
2. Should the public SDK expose path-style calls (openapi-fetch,
   2.8 KiB) or named functions (hey-api, 4.1 KiB)? I recommend named
   functions; it's your call.
3. Do we want breaking-change detection on the generated document in CI (a
   diff against `main`)? This is a proposal only; it was not tried here.
4. Do we accept oRPC's 2.0 upgrade risk, or take Hono + zod-openapi's slower
   type-check in exchange for a larger project?

## Unverified

- Production latency and cold start on Cloudflare: all numbers above are
  local Miniflare and Node.
- Stainless and Speakeasy: paid services, not tried, and pricing not checked.
- Durable Object fit, as described above.
- The share of `apps/api`'s type-check time that comes from routes.
- The Effect McpServer and effect/cli wired end to end: I checked the
  capabilities in source and docs, but did not run them.

## Sources

Packages were read from the installed node_modules on 2026-12-04:
- oRPC 1.17.3: `@orpc/zod@1.17.3 dist/zod4/index.mjs:653-659`
- Effect 4.2.0:
  - `src/http-api/HttpApiError.ts:26` and `:720-724`
  - `src/Schema.ts:6948-6950`
  - `src/http-api/OpenApi.ts:158` (Transform)
  - `src/http-api/HttpApi.ts:257` (reflect)
  - `src/ai/McpServer.ts:624` (visibility) and `:3907` (toolSource)
- Also installed: hono 4.13.23, @hono/zod-openapi 1.6.3, zod 4.6.7,
  @hey-api/openapi-ts 0.99.0, openapi-fetch 0.17.0, openapi-typescript 7.13.0
  (`dist/index.d.ts:321`), @typespec/* 1.18.0. All are MIT.

npm registry, read 2026-12-04:
- @orpc/server dist-tags: latest 1.17.3, beta 2.0.0-beta.54
- @alchemy.run/domain: latest 2.0.0-beta.88
- @ts-rest/core: 3.52.1, modified 2025-06-02
- @typespec/http-server-js: 0.58.0-alpha.30

Alchemy docs, read 2026-12-04:
- https://alchemy.run/domain/http-api/
- https://alchemy.run/domain/mcp/
- https://alchemy.run/domain/cli/

Repository (preprocess/preprocess at 58ed096):
- `apps/api/src/mcp-server.ts:1-40`
- `apps/api/test/mcp-server.test.ts:106-114`
- `apps/api/src/access.ts:89-95`
- `CONTRIBUTING.md:12-21`
- `apps/api/src` (178 `createRoute(` calls in 32 files)
- Earlier study: `origin/research/alchemy-domain-vs-sync:research/alchemy-domain-vs-sync.md`

## Reproduce

Run these in `research/platform-api/spike` after `npm ci`:

```sh
npx tsc -p .
node hono/gen-openapi.ts && node orpc/gen-openapi.ts && node effect/gen-openapi.ts
(cd typespec && npx tsp compile .)
node bench/bundle.ts && node bench/smoke.ts hono orpc effect && node bench/fidelity.ts
node mcp/gen.ts && node mcp/typespec-check.ts
npx esbuild client/run.ts --bundle --platform=node --format=esm --external:miniflare --outfile=dist/client-run.mjs && node dist/client-run.mjs
node bench/client-bundle.ts
npx esbuild cli/main.ts --bundle --platform=node --format=esm --minify --outfile=dist/cli.mjs && node cli/run.ts
node bench/latency.ts
node bench/scale-gen.ts 18 && node bench/scale-check.ts
```
