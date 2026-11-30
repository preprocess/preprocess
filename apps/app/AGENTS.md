# Product application guidance

TanStack Start product application deployed as a Cloudflare Worker.

Auth is Better Auth, served by the API Worker. `/api/auth/*` and `/v1/*` stay on
the app's origin, so session cookies stay first-party: on a stage with
`APP_DOMAIN`, Workers routes send them to the API Worker before this app runs
(`infra/src/stages.ts` `apiRoutesOnApp`), and on workers.dev the app forwards
them through the `API` service binding. Anything the app must add to those
responses, the API has to send itself (it sends `X-Robots-Tag`). Keep the app
fail-closed: the root loader redirects people without a session to `/sign-in`
and people without an organization to `/onboarding`. The only public routes are
sign-in, sign-up, `/invitations/$id` and `/api/auth/*`. A path no route matches
renders the 404 page instead of redirecting (`server/unknown-path.ts`). The
whole app is noindex: `src/server.ts` sends `X-Robots-Tag` on every response,
serves `/robots.txt` (Allow, so crawlers see the noindex), 404s `/sitemap.xml`,
and 308s `/x/` to `/x`.

Reach the API only through `features/auth/client.ts` in the browser and
`server/api.server.ts` in server functions; never import API source into this
app. Shared components belong in `packages/ui` only after a real
cross-application need exists.

`/inbox` is the notification inbox, `/cases` is the organization case list
across agents, and `/agents` lists the organization's agents from `/v1`. Each
agent has a management page at `/agents/$agentId`, addressed by slug, with the
section sidebar of spec 14a; its Cases section (`/agents/$agentId/cases`) lists
the agent's cases, and `/agents/$agentId/cases/$caseId` is the case room; the
old `/cases/$agentId/$caseId` redirects there. Sections without a real page yet
are placeholders in `features/agents/agent-knowledge.tsx`. Settings
(`/settings/*`) share one grouped section sidebar
(`features/settings/settings-nav.tsx`) in the groups of the spec's 2026-11-28
amendment: Account, Organization (People holds Members and Groups as tabs),
Runtime, Developers (Integrations holds GitHub and MCP servers) and Security
(Identity holds Single sign-on and Directory sync as tabs; Audit & data holds
the audit log and retention as tabs). Pages are shown per role
(`useSettingsRole`: Owner, Admin, Developer for a Member in the Developers
group, Operator for any other Member). A page's `roles` keep it out of other
roles' nav and command menu, and a direct visit keeps the header over the
no-access state. Developers see Runtime read-only; Operators see Account and
Organization only. Runtime's Policies page holds Guardrails, Defaults, Network
and Sandboxes as anchored sections, and each setting has one editor: the
spending limit is edited in Billing, by the Owner only. A merged-away route
redirects to its new page and section, and the command menu follows. The old
`/developers/*` settings URLs redirect there. Observability
(`/settings/organization/observability`, for Owners, Admins and Developers)
holds Runs, Logs and, for Owners and Admins, Export, with each run's trace at
`/settings/organization/observability/$runId`; a page marked `wide` in the nav
uses the wider settings chrome. Scrolling panes use `ScrollArea` with
`scroll-fade`.

Agents inherit the organization's secrets and network rules. An agent may
override a network rule for itself, and the UI marks it "Overrides
organization"; it may never override an organization secret.

## Seeded scenarios

The inbox reads live sync (`live-inbox.ts`) in its `live` state and in every
build outside dev, and the sidebar's unread count reads it in every state: the
tab's synced rows, or the page's sync snapshot until they are in; no loader
reads it. Home's `live` state reads live sync too (`live-home.ts`, design doc
11, Home); its other states are seeded personas (`home-seed.ts`). The case list
and the case room's work (answers, checks, approvals, thread) read the API
through server functions in `features/agent-cases/case-api.ts` when their
scenario is `live`, the default in development and the only state outside it;
every other state of those surfaces is seeded. In development, the inbox's other
states, the seeded case states, and the seeded case room chat load seeded data:
`inbox-seed.ts` (reads stick in memory until restart), `case-seed.ts`,
`agent-seed.ts` and `agent-store.ts`, `platform-store.ts`,
`case-room-transcripts.ts`, and the case room's Input files
(`flue-lab-input-samples.ts`, one of each viewer's formats). Builds outside dev
serve none.

Each of those three surfaces is a small set of named states, so every UI state
is reachable locally without other services:

- `src/scenarios/scenarios.ts` is the registry: each surface lists its states
  (`inbox: seeded | empty | all-read | …`). Add a state there, then handle it in
  the surface's data function (`inbox-seed.ts`, `list-org-cases.ts`,
  `case-room-data.ts`, `case-room-transcripts.ts`). The `switch` is exhaustive,
  so TypeScript points at every place to update.
- The selection lives in the `preprocess-scenario` cookie
  (`inbox:empty,cases:few`). `currentScenario()` reads it on the server render
  and in the browser, so both agree.
- In dev, the **States** button (bottom right) switches states and resets
  in-memory writes such as inbox reads.
- Scripts and agents can switch without the UI:
  `GET /api/dev/scenario?set=inbox:empty&return=/inbox` (303 + cookie), or
  `?reset=1`. The route 404s outside dev.

When a real backend lands, replace the surface's data function, not the UI.
