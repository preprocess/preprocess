# Alchemy AI as our case runtime: per-case customer tools, E2B, and what else moves

PRE-258 (under PRE-254), PLAT-229, 2026-12-04. This is research plus a spike. The code is on the scratch branch `research/alchemy-ai-runtime` of preprocess/preprocess. It is not merged and has no PR.

I read no production data, signed up for nothing, and used no paid key. Nothing ran against E2B or a real model. The spike's model is scripted and its sandbox is a mock; each place that matters says so.

## Verdict

**We can move the runtime onto Alchemy AI now. The blocker, tools that only exist per case at run time, is solved without patching anything.** A harness lists an MCP server when it is compiled, but it asks that server for its tools only when a Durable Object instance first opens Pi. So an in-process MCP client that lists the case's stored manifest gives every case its own tools.

The spike proves it offline, in a Durable Object under `alchemy dev`:

- Two customer tools come from a fake deployment's manifest at run time and run in its Dynamic Worker.
- A second case of the same Durable Object class gets a different tool set.
- A crash in the middle of a tool call resumes from the alarm.
- stopWhen ends the run.
- A multiplayer message is stored with its author.
- The turn limit is 100.

The same spike also passes on **pi-durable 1.8.0** through package overrides, so we don't have to go back to Alchemy's 1.5.0 pin.

**Recommendation: go, in phases, given Chip's decision that E2B is every agent's sandbox.** Alchemy gives us four things we would otherwise build ourselves for E2B:
- E2B templates as infrastructure;
- a sandbox Layer we can swap;
- Pi's own coding tools (read, write, edit, bash, grep, glob) working inside E2B;
- a durable alarm wake.

Four caveats:
1. **Customer tool names.** The model sees customer tools as `mcp__case__<name>`. After a crash they are never rerun, even when they have no side effects. An upstream change would fix both.
2. **Compaction hook.** Alchemy doesn't expose pi's `beforeCompact` hook. Our one-big-summary prompt therefore needs a small upstream change or a patch. The settings for one big compaction already pass through.
3. **Sandbox on every turn.** If the harness is given the E2B sandbox, pi opens it on every model turn and every tool call. An E2B failure then fails every tool call, customer tools included. Our own caching sandbox Layer limits the extra calls (section 4).
4. **Beta churn.** Alchemy is in beta: beta.88 lists 24 breaking changes, and its main branch already has more for AI.

**Size: 6 to 8 PRs (my estimate).** The infra upgrade to beta.88 and Effect 4.2 is already clean on typecheck, tests and lint on the scratch branch. Deploy behaviour is unverified.

**Self-hosting on E2B (Chip's 04:02Z decision):**
- **Pointing at a self-hosted E2B.** The e2b SDK can point at E2B Embed. Alchemy's E2B package needs a TLS gateway in front of Embed, which nobody has built or tested.
- **Missing in Embed.** Embed doesn't support a bring-your-own-proxy (BYOP) egress proxy. Header injection and workload identity don't work in its open-source build. Allow lists do work.
- **Egress options.** E2B's allow lists can't express our organizations' domain block lists. A SOCKS5 proxy of ours works on E2B Cloud only, and it can't be a plain Worker.

## 1. Registering customer tools per case at run time

**Why it's hard.** `Pi.Harness` takes its `tools` when it is yielded in the Durable Object's outer Effect (@alchemy.run/pi 2.0.0-beta.88 src/Harness.ts:104–117). That runs once per in-memory instance (src/Storage.ts:49; @alchemy.run/cloudflare src/Workers/DurableObject.ts:883), before the case's first call has stored its manifest. Tool classes also take Effect Schema parameters, not JSON Schema (@alchemy.run/ai src/Tool.ts:30, 410). Today we build one `defineTool` per manifest tool inside the PiHarness factory (apps/runtime/src/case-runtime.ts:1427–1446).

| Candidate | Works? | Evidence |
|---|---|---|
| `harness.raw` / `conversation.raw` | **No, for tools.** | `raw` returns pi's Harness (Harness.ts:1127). Alchemy keeps the registry as a local inside `open` (Harness.ts:665), and pi's Harness has no registry accessor (pi-durable 1.5.0 dist/harness/types.d.ts, `Harness` interface). Pi itself would allow it: "The registry may keep changing while the Harness runs" (dist/harness/harness.d.ts:19; `Registry.install`, types.d.ts:387). `raw` is still needed for multiplayer (section 3). |
| A Pi extension that adds tools | **No**, not without a patch. | `Pi.Extension` tools are static `AI.Tool`s resolved when the harness is yielded (src/Extension.ts:18). An implementation supplies only sections and hooks (Extension.ts:43–68). |
| One generic "dispatch" tool | **Yes**, but worse. | One static tool, `call_tool({ tool, input })`, with the catalog in a prompt section. The model loses each tool's own JSON Schema, and pi validates only the outer shape. Not recommended. |
| A Layer built per request | **No.** | Tools are fixed when the harness is yielded. Yielding `Pi.Harness` inside a method skips the `InstanceSetup` step that registers the alarm wake (Harness.ts:808), so an evicted run would never resume. Reading the manifest synchronously in the outer Effect works only for instances created after it was stored, so the first instance of every new case would have no customer tools. |
| **An MCP server listing the case's manifest** | **Yes, with no patch. Proven.** | "An MCP server gives every tool it lists when an instance opens" (Harness.ts:104). The server's client Layer is built at open with the instance's runtime context, then asked for its tools (Harness.ts:637–665; src/internal/mcp.ts). Our client is an in-process `McpClient` of about 80 lines (spike `src/CaseTools.ts`). It lists `meta.manifest.tools` from the object's storage and runs calls in the deployment's Dynamic Worker, as dispatch.ts does today. |
| An upstream change | **Yes**, a small one. | Let a `Pi.Extension` supply tools when an instance opens, or expose the registry. Separately, map MCP's `readOnlyHint` and `idempotentHint` to Pi's `replay: "safe"`. These are worth proposing to Alchemy, but they aren't prerequisites. |

### What the spike showed

These are from `alchemy dev` in local workerd, with no cloud credentials. Log lines are from the spike's console.

| Check | Result |
|---|---|
| Tools come from the manifest at run time | `CaseTools: listing 2 tools from the stored manifest: lookup_invoice, convert_currency`, then the model was offered `mcp__case__convert_currency, mcp__case__lookup_invoice, workspace_read, workspace_write`. Both customer calls ran in the Dynamic Worker. |
| Different tools per case, same class | Case `b` was offered `mcp__case__lookup_invoice, mcp__case__tax_rate, …`. |
| stopWhen | An `afterTool` hook returned `control: { terminate: true }` once `/workspace/answer.json` parsed. The run settled `done` with no fourth model request. |
| Turn limit | `maxTurns: 100`, Alchemy's default. `null` means no limit (Harness.ts:165, 950). |
| Multiplayer | The entry was stored as `preprocess.message` with data `{"author":"bob@acme.test"}`, read as a user message, and answered. |
| Crash during a 4-second tool call | Alchemy's alarm callback restarted the object within a second, before any other request reached it. It listed the tools again from storage. The interrupted call came back as `Tool mcp__case__lookup_invoice was interrupted and may have partially run`, and the run finished. |

### What the MCP route costs

- **Names.** The model sees `mcp__case__<name>` (src/internal/mcp.ts:10). Capture, eval replay and tool stats have to strip the prefix. An agent's instructions that name a tool still read correctly to a model, but the name differs.
- **No replay.** The MCP registration sets no `replay` (mcp.ts:32–68), so Pi treats every customer tool as unsafe to rerun. After a crash the model is told the call was interrupted, even for a read-only lookup. Today we replay side-effect-free tools (case-runtime.ts:1432).
- **One list per instance.** The list is read once per instance. A case's deployment is pinned at start, so this holds. A deployment swapped mid-case would need the instance restarted.
- **Platform tools.** `schema_*`, `options_*`, `decide`, `groups_list`, `tag_group`, `memory_propose` and `search_cases` can be `AI.Tool`s with Effect Schema; the spike's `workspace_*` tools are. Or they can sit behind a second in-process MCP server that keeps today's JSON Schemas, with prefixed names.

## 2. pi-durable: stay current, no need to go back

- **The pins.** Alchemy pins pi-durable, pi-ai, pi-env and pi-codemode at exactly 1.5.0, on beta.88 (`npm view @alchemy.run/pi@2.0.0-beta.88 dependencies`) and on main (packages/pi/package.json:77–78 at 434de608). We run 1.6.1 (apps/runtime/package.json), and npm's latest is 1.8.0 (2026-12-03).
- **The 1.8.0 rerun.** I ran the spike again with every `@earendil-works/*` package overridden to 1.8.0. Everything in section 1 passed again: run-time tools, stopWhen, the author entry, and the crash resume.
- **The type errors.** `tsc` over @alchemy.run/pi's own sources finds 3 errors:
  - the `onYield` hook's result shape, which 1.6.1 changed (Harness.ts:617); we don't use `onYield`;
  - `JsonValue` no longer exported from chord, twice (Tool.ts:19, internal/mcp.ts:1); these are type-only.

  So the cost is a package override plus a two-line patch until Alchemy bumps its pin.
- **Not tested.** The pi-env daemon that Alchemy installs into each sandbox is pinned to the 1.5.0 tarball (src/Sandbox.ts:14–27). A 1.8 client talking to that daemon is **unverified**, because the spike's sandbox is a mock.
- **Going back to 1.5.0** also works and Chip allows it. But conversations stored by 1.6.1 can't be opened by 1.5.0 (roll-forward rule, handoffs/PRE-211/pi-durable-deep-dive.md section 1.12), so staging and production test cases would be wiped. That buys nothing over the override.

## 3. What else moves

| Area | Today | On Alchemy AI | Status |
|---|---|---|---|
| Harness host | `agents` PiHarness on Lifecycle in a plain Durable Object (case-runtime.ts:1420) | `Pi.Harness` in an Alchemy Effect Durable Object, woken by an Alchemy callback on the alarm (Harness.ts:808) | Proven: resumed after a crash. |
| Prompt extensions (agent, memory, schema sections) | `defineExtension` (case-runtime.ts:1448) | `Pi.Extension` sections, static or rendered per request | Proven for the `agent` section, rendered from the stored manifest. |
| Approvals | The call doesn't run; the model is told to end its turn (case-runtime.ts:735–787) | Same code inside the MCP `callTool` | Same path, not rebuilt in the spike. Alchemy's `beforeTool` can only block or rewrite (Extension.ts:43–50), so pi's park-on-approval gate would need `raw` or a patch. |
| Output schema and `decide` tools | Platform tools with JSON Schema | `AI.Tool` with Effect Schema, or a second in-process MCP server | The pattern is shown by `workspace_*`. `decide` and OCR stay in packages/models. |
| Capture and spend gate | A wrapper around each model stream (case-runtime.ts:1473–1550) | A `LanguageModel` wrapper that fails the stream to refuse, plus the `beforeRequest`/`afterResponse` hooks for capture | Not built. A refused request turns into a model error, which pi retries unless we also abort the conversation. |
| One big compaction | Settings plus a `beforeCompact` hook that writes our large summary (summaries.ts:16–21, 73) | The settings pass through (Harness.ts:117), and the spike sets ours | **Gap.** Alchemy's extension hooks don't include `beforeCompact` (Extension.ts:43–68), though pi has it (types.d.ts:981). Without it, pi writes its own "concise" summary, capped at 0.8 × `reserveTokens`. The fix is about 10 lines upstream, or a `pnpm patch`. |
| Turn limit: default 100, or none | `manifest.maxTurns ?? DEFAULT_MAX_TURNS` (case-runtime.ts:1682) | `AgentOptions.maxTurns`: default 100, `null` for no limit (Harness.ts:165, 950) | Proven. |
| stopWhen | Not built yet | An `afterTool` hook returning `control.terminate` | Proven. |
| Multiplayer chat through submit | `harness.submit(text, { entry, whenBusy })` (case-runtime.ts:2344) | `conversation.raw` → `submit({ …, entry })` (pi types.d.ts:42). Alchemy's own `SubmissionDraft` has no `entry`. | Proven. |
| Model routing (packages/models) | A pi-ai provider with `routeFetch`, organization endpoints, pricing plus 5% (models.ts) | One `AI.Model` per model name. Its `LanguageModel` Layer is built per instance when Pi opens, so it can read the organization's endpoint from storage. See the notes below the table. | Typechecked sketch only (spike `src/models-preprocess.ts`). |
| Code mode | Computer's `CodemodeBackend` | `AI.CodeMode` with QuickJS or Worker Loader eval | Not tested. |
| Tests | Vitest in workerd through `@cloudflare/vitest-plugin` | Alchemy objects run through Alchemy's generated entry | **Unverified** whether `vitest-plugin` can host them. Alchemy's own tests drive `alchemy dev`. |

**Model routing notes.**
- **Baseten.** Baseten serves Chat Completions. `@effect/ai-openai-compat` 4.2.0 speaks it (OpenAiClient.ts:191). Alchemy's `AIOpenAI.Model` uses `@effect/ai-openai`, which posts to `/responses` (OpenAiClient.ts:268), so it can't reach Baseten.
- **Qwen** maps to `AICloudflare.Model`.
- **Pricing stays ours.** Alchemy prices every model at 0 (src/internal/provider.ts:358).
- **Reasoning is per model, not per request.** Per-request options are dropped and `reasoning: false` is set (provider.ts:175, 359). The deployer's reasoning level becomes configuration on the model's Layer.
- **Real limits must be set per model.** The defaults are a 128,000-token window and 8,192 output tokens (ai src/Model.ts:14–16). Chip asked for no output cap of our own.
- **Model names are fixed at compile time.** An organization's endpoint becomes a per-case override of one of those names.

## 4. E2B through Alchemy

**Sandbox Layer.**
- **Kill versus pause.** `AIE2B.Sandboxes` creates sandboxes with `timeout: 600` and no `autoPause` (ai src/E2B/index.ts:41, 54). E2B kills a sandbox at its timeout unless told to pause (docs.e2b.dev/faq/sandbox-lifetime, per handoffs/PRE-211/research/e2b-sandbox.md section 1). So an idle case loses its files after 10 minutes. We need our own Layer with `autoPause: true`. The spike has one in `src/e2b.ts`, typechecked and never run.
- **The sandbox is opened on every turn.** Giving the harness `AI.Sandboxes` means pi builds the sandbox environment for every generation and every tool call, with no cache (pi-durable dist/harness/generation.js:76, tool.js:388, harness.js:167). Alchemy opens the sandbox each time it does (src/Sandbox.ts:87–100). Measured with the mock: two opens per turn, and pi-env's install check on each one. When the environment failed, every tool call failed, customer tools included: all three results read `[error] Sandbox: …`. With `AIE2B.Sandboxes`, each open is a list and a connect against E2B's API.
- **The two ways out:**
  - Our Layer keeps one handle per key in memory. That gives one connect per instance and one install check, but tool calls still depend on E2B being up.
  - Or give the harness no sandbox, and have our own file and shell tools call E2B only when used. That loses Pi's coding tools.
- **pi-env download.** pi-env is downloaded with `curl` from registry.npmjs.org into each new sandbox (Sandbox.ts:14–27). Allow that host, or bake the daemon into the template.

**Self-hosting with an E2B account or self-hosted E2B (Captain's three checks).** These come from a source read by a sub-thread, spot-checked by me. Nothing was run, and nothing was run against Embed.

1. **Can our code point at Embed?**
   - **The e2b SDK: yes.** It uses `E2B_API_URL` and `E2B_SANDBOX_URL` exactly as given (e2b-dev/E2B js-sdk src/connectionConfig.ts ~493–566, at 0f14e0a). Embed exports those two, over plain HTTP, on ports 3000 and 3002 (e2b-dev/runtime embed/compose/compose.yaml ~589 at 6820fbe).
   - **@alchemy.run/e2b and `AIE2B.Sandboxes`: only with a gateway.** They read only `E2B_DOMAIN` (src/AuthProvider.ts:191). They always call `https://api.<domain>` and `https://49983-<id>.<domain>` (@distilled.cloud/e2b 1.0.0-rc.23 src/credentials.ts:44, ~215). So a self-hosted Embed needs a TLS gateway in front of it: `api.<D>` → :3000, and `*.<D>` → :3002 with the Host header kept. Nobody has built or tested one (**unverified**).
   - **Keys.** Alchemy's `E2B.ApiKey` resource needs a personal token and a team id (`POST /api-keys`). Whether Embed accepts that is **unverified**. Embed's own team key is generated per install by its seed step. beta.88 says to "set `E2B_DOMAIN` when your project lives on another control-plane domain".
2. **What Embed lacks.**
   - **Egress proxy (BYOP).** Rejected: "egress proxy is not supported by this orchestrator build" (runtime packages/orchestrator/pkg/server/sandboxes.go:199–216). docs.e2b.dev/network/byop says the same for self-hosted deployments.
   - **Header injection and workload identity.** These requests are validated and stored, but no open-source code applies them. The changelog points to an enterprise component. Treat both as unavailable in Embed (**unverified** at run time).
   - **Pause and resume.** Present. A refused pause answers 503, and the sandbox keeps running. Paused retention and lifecycle webhooks exist in code but are untested.
   - **Limits.** Embed's defaults are 10 concurrent sandboxes per team and a 1-hour lifetime (embed/compose/README.md 207–216).
   - **Allow and deny lists.** These work: it's the same open-source firewall (orchestrator/main.go 54–63).
3. **Egress options.**
   - **E2B's allow lists**, on Cloud and Embed:
     - Domains match on HTTP Host (port 80) and TLS SNI (port 443) only, and need `denyOut: ["0.0.0.0/0"]`.
     - A domain can't be denied.
     - 8.8.8.8 stays open for all traffic whenever any domain is listed (docs.e2b.dev/network/internet-access).

     Organizations' block lists can't be expressed, and sandbox traffic no longer passes through our Outbound gateway for logging.
   - **A SOCKS5 proxy of ours (BYOP)**, on Cloud and BYOC only, not Embed:
     - TCP only, and it fails closed.
     - E2B's infrastructure must be able to reach it.
     - It can't be a plain Worker: inbound raw TCP to a Worker needs Spectrum, which is in public beta (developers.cloudflare.com/workers/runtime-apis/handlers/connect). So it runs on a VM or container outside Workers, and self-hosters would run one too.

## 5. Effect 4.2 and Alchemy beta.88

- **The infra bump** on the scratch branch, as its own commit:
  - `alchemy`, `@alchemy.run/cloudflare` and `@alchemy.run/planetscale` from beta.87 to beta.88;
  - `effect` and `@effect/platform-node` from ^4.1.4 to ~4.2.0.

  `pnpm install` passes with peer warnings: `@distilled.cloud/*` rc.23 wants effect ~4.1.7. Infra `tsc` reports 0 errors. `vitest` passes 12 of 12. `pnpm lint` passes, including `wrangler-config.ts --check`. I didn't run `alchemy plan` or deploy, since there were no credentials.
- **The breaking changes in beta.88 that touch us:**
  - Effect peers: the notes say ~4.1.7, but the published packages declare ~4.2.0.
  - Runtime `Config` now returns env strings unchanged, so JSON-looking values are no longer parsed.
  - A container's relative `dockerfile` now resolves against `context`. Ours go through `at()`.
  - E2B tokens need `E2B_TEAM_ID`.

  Source: alchemy.run/blog/2026-12-01-beta-88, "Breaking changes (24)".
- **Alchemy's main branch has moved since beta.88.** It has more breaking AI changes:
  - #4011, "name session hosts and harness storages after what a session runs in";
  - #3470, "run a sandbox's bindings in a gateway";
  - #3999, which deletes sessions.

  It also adds `AI.Sandboxes` on Cloudflare Containers (#4031). Pin exact betas, and budget an upgrade pass for each one.
- **Effect at the runtime's edges.** The runtime Worker and `CaseRuntime` must become Alchemy Effect classes. Today the runtime is `Cloudflare.Worker("Runtime", { main })` in the async style (infra/alchemy.run.ts:732). Product logic can stay as async functions called from Effect; the spike's methods are thin `Effect.fn`s.

## 6. Migration plan and size

A merge to `main` deploys production (AGENTS.md), so each step lands working. Cases already open finish on the old class or are wiped. We're not in production.

1. **Infra to beta.88 and Effect 4.2.** Small: 2 files. Check the plan diff on staging first.
2. **The runtime skeleton:**
   - an Effect Worker and a new `CaseRuntime` class;
   - `Pi.Harness` on `PiCloudflare.DurableObjectStorage`;
   - the pi-durable 1.8 override and the two-line patch;
   - `CaseTools` (in-process MCP) over today's dispatch and Outbound;
   - prompt sections, stopWhen and the turn limit.

   Medium.
3. **Platform tools, approvals, capture and spend gate.** Medium to large.
4. **Models:** `AI.Model` Layers on `@effect/ai-openai-compat` and `AICloudflare.Model`, organization endpoints read at open, real limits, and pricing from usage. Medium.
5. **E2B:**
   - our caching sandbox Layer with `autoPause`;
   - `E2B.Template` per preset, with pi-env baked in;
   - case files copied in read-only (handoffs/PRE-211/research/e2b-sandbox.md section 5);
   - the answer file in `/workspace`;
   - deleting the sandbox with the case;
   - egress set to Chip's choice.

   Large.
6. **Multiplayer and compaction:** the message path through `raw` submit, plus the `beforeCompact` upstream PR or patch. Small.
7. **Deletes:**
   - `agents` PiHarness, Computer and the Sandbox SDK classes;
   - `sandbox.ts`, `layers.ts` and `file-tools.ts`;
   - the self-hosting docs updated for an E2B account or Embed with a gateway.

   Medium.

apps/runtime/src is 6,401 lines today (`wc -l`). My estimate is about 2,500 lines removed or rewritten and 1,500 to 2,000 added, in 6 to 8 PRs. That excludes beta churn.

## Decisions for Chip

1. **Move the runtime onto Alchemy AI?** Recommended: yes, in the phases above. The alternative is to stay on `agents` PiHarness and write our own E2B integration, which needs about 500 to 800 lines of our own (e2b-sandbox.md section 3).
2. **Which pi-durable?** Recommended: stay current (1.8.x) with an override and a two-line patch to @alchemy.run/pi. The other choice is to go back to Alchemy's 1.5.0 pin and wipe the conversations stored by 1.6.1.
3. **Customer tool names.** Accept `mcp__case__<name>` now, with no patch (recommended). Or wait for, or carry, an upstream change that gives native names and replay flags.
4. **Pi's own coding tools in E2B?** Recommended: yes, behind our caching sandbox Layer. Then every turn touches E2B, and an E2B outage fails all tool calls. The other choice is our own file and shell tools that touch E2B only when called.
5. **Compaction hook.** Recommended: an upstream `beforeCompact` PR to Alchemy, with a `pnpm patch` until it lands. The other choice is pi's built-in summary.
6. **Self-hosted E2B and egress.** For Embed, do we ship a TLS gateway that self-hosters run, or tell them to use an E2B Cloud account? For egress, E2B allow lists lose our domain block lists. A SOCKS5 proxy outside Workers works on Cloud and BYOC only.

## Open questions (not asked for; ideas only)

- The app's case thread could read pi's conversation through `watch` and `entries` over a WebSocket, instead of our thread table plus sync. Nothing here needs it.
- Measure the round trip from a Durable Object to E2B per turn with a Hobby key, before deciding decision 4.
- Alchemy's main branch now has `AI.Sandboxes` on Cloudflare Containers (#4031). It would be a fallback if Embed proves heavy for self-hosters, but it contradicts the E2B-only decision.

## Sources (read 2026-12-04)

- **npm:** `@alchemy.run/ai`, `@alchemy.run/pi` and `@alchemy.run/e2b` 2.0.0-beta.88, unpacked with `npm pack`. Also `@earendil-works/pi-durable` 1.5.0 and 1.8.0 (`dist/harness/*`), `effect` 4.2.0 (`src/ai/*`), `@effect/ai-openai` and `@effect/ai-openai-compat` 4.2.0, and `@distilled.cloud/e2b` 1.0.0-rc.23.
- **GitHub:**
  - alchemy-run/alchemy at 434de608 (2026-12-03): examples/cloudflare-pi, packages/cloudflare, packages/pi, and the website blog for beta.88;
  - e2b-dev/E2B at 0f14e0a;
  - e2b-dev/runtime at 6820fbe.
- **Docs:** alchemy.run (`/ai/*`, `/environments/local-development`, `/cloudflare/local-development`), docs.e2b.dev (network/internet-access, network/byop, billing), and developers.cloudflare.com (workers/runtime-apis/handlers/connect).
- **Our code:** preprocess/preprocess at fa6ac88. Background: handoffs/PRE-211 (pi-durable-deep-dive.md, runtime-e2e.md, agent-modes.md, research/alchemy-ai-domain.md, research/e2b-sandbox.md).
- **The spike:** `research/alchemy-ai-runtime/spike` on the scratch branch. The E2B Embed source notes are in `research/alchemy-ai-runtime/e2b-selfhost.md` on the same branch.
