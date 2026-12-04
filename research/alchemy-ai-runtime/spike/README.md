# Spike: @alchemy.run/pi with run-time customer tools (PRE-258)

Scratch code on `research/alchemy-ai-runtime`. Never merged, never deployed, no
PR. The findings are in `research/alchemy-ai-runtime.md` on this branch and in
the project drive at `handoffs/PRE-211/research/alchemy-ai-runtime.md`.

## What it is

One Alchemy Worker (`src/Api.ts`) and one Durable Object (`src/CaseRuntime.ts`)
that runs `@alchemy.run/pi` 2.0.0-beta.88 on the object's SQLite.

- **Run-time tools.** `src/CaseTools.ts` lists one MCP server, `case`, at
  compile time. Its client is an in-process `McpClient` (no network). The
  harness builds it when an instance first opens Pi, and the client then lists
  the tools in the manifest the case stored at start. Calls go to the
  deployment's code in a Dynamic Worker (`WorkerLoader`), as `dispatch.ts`
  does today. The model sees them as `mcp__case__<name>`.
- **Fake deployment.** `src/deployment.ts` is the module source of two fake
  agents. Each serves `GET /manifest` and `POST /tools/<name>`. Variant `a` has
  `lookup_invoice` and `convert_currency`. Variant `b` has `lookup_invoice`
  and `tax_rate`.
- **Model.** `src/model.ts` is a scripted Effect AI `LanguageModel`, so the
  spike runs with no API key. It logs the tools each request offers.
- **Sandbox: MOCKED.** `src/sandbox.ts` is an in-memory stand-in with
  `AI.Sandboxes`' three operations. There was no E2B key, and no sign-up was
  allowed. `src/e2b.ts` holds the E2B Layer the spike would use instead. It is
  typechecked but has never run.
- **Prompt and stopWhen.** `src/AgentPrompt.ts` is a `Pi.Extension`. It renders
  the agent's instructions from the stored manifest. It also ends the run with
  Pi's `control.terminate` once `/workspace/answer.json` parses.
- `src/models-preprocess.ts` is typechecked only. It shows how a Baseten or
  organization endpoint would be an `AI.Model` on `@effect/ai-openai-compat`.

## Run it

```sh
bun install
node_modules/.bin/alchemy dev --stage spike --no-input   # local workerd, no cloud credentials
curl -XPOST localhost:1337/cases/c1/start -H 'content-type: application/json' -d '{"text":"Reconcile invoice INV-7."}'
curl -XPOST localhost:1337/cases/c2/start -H 'content-type: application/json' -d '{"text":"Reconcile invoice INV-7.","variant":"b"}'
curl -XPOST localhost:1337/cases/c1/message -H 'content-type: application/json' -d '{"author":"bob@acme.test","text":"Bob: also INV-8","requestId":"m1"}'
curl -XPOST localhost:1337/cases/c3/begin -H 'content-type: application/json' -d '{"text":"Reconcile invoice SLOW."}'
curl -XPOST localhost:1337/cases/c3/crash -H 'content-type: application/json' -d '{}'
curl localhost:1337/cases/c3/transcript
```

## What it showed (2026-12-04, pi-durable 1.5.0, then again on 1.8.0 through overrides)

- **Tools from the manifest.** The model was offered
  `mcp__case__convert_currency`, `mcp__case__lookup_invoice`, `workspace_read`
  and `workspace_write`. Both customer tools ran in the Dynamic Worker.
- **Per-case tool sets.** Case `b` of the same Durable Object class was
  offered `mcp__case__tax_rate` instead of `convert_currency`.
- **stopWhen.** The run ended `done` after the answer-file write, with no
  fourth model request.
- **Turn limit.** `maxTurns` was 100, Alchemy's default.
- **Multiplayer.** A message went through the raw Pi conversation with an
  author entry. It was stored as `preprocess.message`, with
  `{"author":"bob@acme.test"}`, and answered.
- **Crash mid-tool.** The instance was killed during a 4-second tool call.
  Alchemy's alarm callback restarted it within a second, before any other request reached it. The tools were listed
  again from storage, the interrupted call came back as an error, and the run
  finished.
- **With `AI.Sandboxes` given to the harness** (a separate experiment, not on
  this branch), the sandbox was opened twice per turn: once for the
  generation and once for the tool call. Every tool call failed when the
  sandbox could not serve Pi's daemon, customer tools included.
