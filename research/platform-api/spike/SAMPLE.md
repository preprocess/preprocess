# Sample contract used by every proof

Every stack in this spike implements the same ten operations, the same error
shape and the same three webhook payloads, so their OpenAPI, clients, MCP tool
lists, bundles and timings compare like for like. Handlers are stubs: they
validate input, build a response from it and return. No database.

All paths are under `/v1/orgs/{org}`. Auth is `Authorization: Bearer <token>`.
The stub reads the token as the caller: `pp_*` is an API key (scopes come
from the part after `pp_`, comma-separated, e.g. `pp_cases:read,cases:write`),
anything else is a person.

| operationId         | Method + path                                           | Scope             | Actor  | MCP                            |
| ------------------- | ------------------------------------------------------- | ----------------- | ------ | ------------------------------ |
| `listCases`         | GET `/cases?agent&status&assignee&group&cursor&limit`   | cases:read        | any    | readOnly                       |
| `getCase`           | GET `/cases/{id}`                                       | cases:read        | any    | readOnly                       |
| `createCase`        | POST `/cases` (header `Idempotency-Key`) -> 202         | cases:write       | any    | idempotent (with key)          |
| `editAnswers`       | PATCH `/cases/{id}/answers`                             | cases:write       | any    | idempotent                     |
| `approveApproval`   | POST `/cases/{id}/approvals/{approval}/approve`         | approvals:decide  | person | never exposed                  |
| `cancelCase`        | POST `/cases/{id}/cancel`                               | cases:write       | any    | destructive                    |
| `deleteCase`        | DELETE `/cases/{id}`                                    | cases:delete      | any    | destructive, idempotent        |
| `runEvalSuite`      | POST `/eval-suites/{suite}/runs` -> 202                 | evals:run         | any    | long-running (poll getEvalRun) |
| `getEvalRun`        | GET `/eval-runs/{run}`                                  | evals:read        | any    | readOnly                       |
| `promoteDeployment` | POST `/agents/{agent}/deployments/{deployment}/promote` | deployments:write | any    | destructive                    |

Schemas:

- `CaseStatus`: `queued | running | needs_review | needs_group | completed | failed | cancelled`.
- `CaseSummary`: `id, agent, status, title, assignees: string[], waitingOn: string|null, createdAt, updatedAt` (ISO strings).
- `Answer`: `{ path: string, value: unknown, source: "agent"|"human", confirmed: boolean, stale: boolean }`.
- `Approval`: `id, level: "completion"|"value"|"tool", target: string|null, group: string|null, status: "pending"|"approved"|"rejected"`.
- `Case`: CaseSummary + `answers: Answer[]`, `approvals: Approval[]`, `files: {id,name,size}[]`.
- `CreateCase` body: `agent` (slug), `deployment?`, `text?`, `files: string[]` (default []), `input?: Record<string, unknown>`; deprecated field `priority?: number` (deprecated in OpenAPI).
- `EditAnswers` body: `changes: { path: string, value: unknown }[]` (1..5000).
- `Accepted`: `{ id, status, statusUrl }`.
- `EvalRun`: `{ id, suite, status: "queued"|"running"|"passed"|"failed", passed, failed, total }`.
- `Error` body: `{ error: { code: string, message: string } }` for 400, 403, 404, 409, 429.
- Webhook payloads (OpenAPI 3.1 `webhooks`): `case.completed`, `case.failed`, `case.needs_group`, each `{ id, type, createdAt, data: { case: CaseSummary } }` (`needs_group` adds `data.group`).

Stub behaviour: `approveApproval` returns 403 for any `pp_*` caller; any op
returns 403 when an API key lacks the scope. `listCases` returns `limit`
synthetic rows (default 50). `getCase` returns a case with 200 answers.
`editAnswers` returns `{ stale: [paths of the first 10 changes] }`.

Every stack's Worker (`<stack>/worker.ts`) exports a default `fetch` and serves
`GET /v1/openapi.json` with the generated document. Each stack also writes
`<stack>/out/openapi.json` and `<stack>/out/mcp-tools.json` (the tools/list a
caller with key `pp_cases:read,cases:write` sees, and the full list).
Bench harness: `bench/` (bundles each worker with esbuild, loads it in
Miniflare, measures bundle size, cold start and request latency).
