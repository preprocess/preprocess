import type { ScenarioState } from "../../scenarios/scenarios";
import type { InboxItem } from "../inbox/notification";
import type { ApiHomeCard, HomeData } from "./home-api";

// Seeded home personas for development and renders (PRE-178, PRE-180). Each
// is what GET /home and the inbox would answer for that person.

export type HomeScenario = Exclude<ScenarioState<"home">, "live" | "loading">;

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const card = (
  name: ApiHomeCard["card"],
  kind: ApiHomeCard["kind"],
  fields: Partial<ApiHomeCard> = {},
): ApiHomeCard => ({
  id: name,
  card: name,
  kind,
  agent: null,
  name: null,
  count: null,
  at: null,
  deploy: null,
  ...fields,
});

const role = (...names: (keyof HomeData["roles"])[]): HomeData["roles"] => ({
  owner: names.includes("owner"),
  admin: names.includes("admin"),
  developer: names.includes("developer"),
  operator: names.includes("operator"),
  viewer: names.includes("viewer"),
});

// Built per read, so ages stay as seeded however long the server runs.
function seeds() {
  const curve = (base: number, slope: number, wave: number) =>
    Array.from({ length: 24 }, (_, h) =>
      Math.max(0, Math.round(base + slope * h + wave * Math.sin(h / 2.2))),
    );

  const AGENTS: NonNullable<HomeData["agents"]> = {
    total: 6,
    items: [
      {
        slug: "claims-intake",
        status: "ready",
        live: true,
        hours: curve(4, 0.4, 2),
      },
      {
        slug: "invoice-matching",
        status: "failed",
        live: true,
        hours: curve(9, -0.3, 2),
      },
      {
        slug: "kyc-review",
        status: "building",
        live: true,
        hours: curve(3, 0.3, 1.5),
      },
      {
        slug: "supplier-onboarding",
        status: "waiting",
        live: false,
        hours: curve(2, 0.25, 2),
      },
    ],
  };

  const caseRow = (
    id: string,
    title: string,
    slug: string,
    status: string,
    minutes: number,
  ) => ({
    id,
    agent: { id: slug, slug },
    title,
    status,
    updatedAt: ago(minutes),
  });

  const CASES: NonNullable<HomeData["cases"]> = {
    items: [
      caseRow("case_01", "Claim 48213", "claims-intake", "waiting", 3),
      caseRow("case_02", "Invoice INV-2291", "invoice-matching", "running", 6),
      caseRow("case_03", "Account 7734", "kyc-review", "completed", 12),
      caseRow(
        "case_04",
        "Supplier SUP-0412",
        "supplier-onboarding",
        "running",
        18,
      ),
      caseRow("case_05", "Claim 48207", "claims-intake", "completed", 24),
    ],
  };

  const TODAY: NonNullable<HomeData["today"]> = {
    running: 47,
    waiting: 3,
    done: 228,
    failed: 13,
    deploys: 4,
  };

  const ZERO: NonNullable<HomeData["today"]> = {
    running: 0,
    waiting: 0,
    done: 0,
    failed: 0,
    deploys: 0,
  };

  const ACTIVITY: NonNullable<HomeData["activity"]> = {
    since: ago(24 * 60),
    hours: Array.from({ length: 24 }, (_, hour) => {
      const day = Math.max(0, Math.sin(((hour - 6) / 24) * Math.PI * 2));
      const started = Math.round(2 + day * 24 + (hour % 3));
      return {
        started,
        done: Math.max(0, started - 3 - (hour % 2)),
        failed: hour % 7 === 3 ? 2 : hour % 5 === 0 ? 1 : 0,
      };
    }),
  };

  const EMPTY_ACTIVITY: NonNullable<HomeData["activity"]> = {
    since: ago(24 * 60),
    hours: Array.from({ length: 24 }, () => ({
      started: 0,
      done: 0,
      failed: 0,
    })),
  };

  const PEOPLE = [
    { id: "user_ada", name: "Ada Park", image: null },
    { id: "user_theo", name: "Theo Grant", image: null },
    { id: "user_mina", name: "Mina Okafor", image: null },
    { id: "user_luis", name: "Luis Romero", image: null },
    { id: "user_jo", name: "Jo Becker", image: null },
  ];

  const MEMBERS: NonNullable<HomeData["members"]> = {
    count: 9,
    groups: 4,
    seats: { used: 9, limit: 10 },
    sso: true,
    people: PEOPLE,
  };

  // An owner alone in a new org takes no seat (product-spec.md:211).
  const NEW_MEMBERS: NonNullable<HomeData["members"]> = {
    count: 1,
    groups: 0,
    seats: { used: 0, limit: 3 },
    sso: true,
    people: [PEOPLE[0]],
  };

  const inboxItem = (
    id: string,
    kind: InboxItem["kind"],
    title: string,
    minutes: number,
    slug: string,
    fields: Partial<InboxItem> = {},
  ): InboxItem => ({
    id,
    kind,
    title,
    summary: "",
    body: "",
    createdAt: ago(minutes),
    unread: true,
    link: { kind: "case", agentId: slug, caseId: `case_${id}` },
    ...fields,
  });

  const REVIEW = inboxItem(
    "w1",
    "case-update",
    "Claim 48213",
    52,
    "claims-intake",
    {
      details: [
        { label: "Step", value: "Coverage check" },
        { label: "Waiting on", value: "Claims team" },
      ],
    },
  );
  const PAYOUT = inboxItem(
    "w2",
    "approval",
    "Approve payout",
    41,
    "claims-intake",
    {
      summary: "Claim 48197",
      details: [{ label: "Tool", value: "payout" }],
    },
  );
  const MENTION = inboxItem(
    "w3",
    "mention",
    "Dana Ortiz mentioned you",
    22,
    "invoice-matching",
    {
      summary: "Invoice INV-2291",
      details: [{ label: "From", value: "Dana Ortiz" }],
    },
  );

  const WAITING: readonly InboxItem[] = [
    REVIEW,
    PAYOUT,
    MENTION,
    inboxItem("w4", "memory", "Memory proposal", 15, "kyc-review"),
    inboxItem("w5", "review", "Account 7734", 9, "kyc-review"),
    inboxItem("w6", "case-update", "Claim 48219", 4, "claims-intake"),
  ];

  const GUARDRAIL: InboxItem = {
    id: "g1",
    kind: "guardrail",
    title: "Guardrail change requested",
    summary: "",
    body: "",
    createdAt: ago(4 * 60),
    unread: true,
    link: {
      kind: "guardrail",
      requestId: "gr_1",
      agentSlug: "invoice-matching",
    },
    details: [
      { label: "Requested by", value: "Dana Ortiz" },
      { label: "Auto-approve limit", value: "$2,500 → $5,000" },
      { label: "Applies to", value: "Production" },
    ],
  };

  const FAILED_DEPLOY = card("fix-failed-deploy", "broken", {
    id: "fix-failed-deploy:a2",
    agent: { id: "a2", slug: "invoice-matching" },
    deploy: {
      commit: "4f2c1d9",
      branch: "main",
      by: "Sam Lee",
      at: ago(12),
      log: [
        "build started from main@4f2c1d9",
        "error src/match.ts:42  Type 'Invoice' is not assignable",
        "exit 1 failed · 0 deployed",
      ],
    },
  });

  const RECONNECT = card("reconnect-mcp", "broken", {
    id: "reconnect-mcp:salesforce",
    name: "Salesforce",
  });
  return {
    ACTIVITY,
    AGENTS,
    CASES,
    EMPTY_ACTIVITY,
    FAILED_DEPLOY,
    GUARDRAIL,
    MEMBERS,
    MENTION,
    NEW_MEMBERS,
    RECONNECT,
    REVIEW,
    TODAY,
    WAITING,
    ZERO,
  };
}

const base = (
  roles: HomeData["roles"],
  today: HomeData["today"],
): HomeData => ({
  roles,
  cards: [],
  dismissed: [],
  agents: null,
  cases: null,
  deployed: true,
  today,
  activity: null,
  members: null,
  setup: null,
});

const SETUP: NonNullable<HomeData["setup"]> = {
  active: true,
  agent: null,
  firstCase: null,
  invited: 0,
  group: null,
  sso: null,
  cli: null,
  steps: ["deploy", "invite", "group", "sso"],
};
const DEVELOPER_SETUP: NonNullable<HomeData["setup"]> = {
  ...SETUP,
  steps: ["cli", "deploy", "case"],
};
const INVOICES = { id: "a_invoices", slug: "invoices" };

export function seededHome(state: HomeScenario): {
  home: HomeData;
  waiting: readonly InboxItem[];
} {
  const {
    ACTIVITY,
    AGENTS,
    CASES,
    EMPTY_ACTIVITY,
    FAILED_DEPLOY,
    GUARDRAIL,
    MEMBERS,
    MENTION,
    NEW_MEMBERS,
    RECONNECT,
    REVIEW,
    TODAY,
    WAITING,
    ZERO,
  } = seeds();
  switch (state) {
    case "new-owner":
      return {
        home: {
          ...base(role("owner"), TODAY),
          cards: [
            card("deploy-first-agent", "setup"),
            card("invite-team", "setup"),
            card("create-group", "setup"),
            card("set-up-sso", "setup"),
          ],
          deployed: false,
          today: ZERO,
          agents: { total: 0, items: [] },
          cases: { items: [] },
          activity: EMPTY_ACTIVITY,
          members: NEW_MEMBERS,
          setup: SETUP,
        },
        waiting: [],
      };
    case "new-owner-partial":
    case "first-agent-live":
    case "new-owner-done": {
      const partial = state === "new-owner-partial";
      const all = state === "new-owner-done";
      return {
        home: {
          ...base(role("owner"), TODAY),
          deployed: true,
          today: ZERO,
          agents: { total: 1, items: [] },
          cases: { items: [] },
          activity: EMPTY_ACTIVITY,
          members: all ? { ...NEW_MEMBERS, count: 3 } : NEW_MEMBERS,
          setup: {
            ...SETUP,
            agent: INVOICES,
            firstCase: { id: "c_first" },
            invited: partial || all ? 2 : 0,
            group: all ? "Finance" : null,
            sso: all ? "Okta" : null,
          },
        },
        waiting: [],
      };
    }
    case "owner":
      return {
        home: {
          ...base(role("owner"), TODAY),
          cards: [
            card("review-invitations", "broken", { count: 2 }),
            card("fix-directory-sync", "broken", { count: 1 }),
          ],
          agents: AGENTS,
          cases: CASES,
          activity: ACTIVITY,
          members: MEMBERS,
        },
        waiting: [GUARDRAIL],
      };
    case "new-developer":
      return {
        home: {
          ...base(role("developer"), TODAY),
          cards: [
            card("install-cli", "setup"),
            card("deploy-template", "setup"),
            card("run-test-case", "setup"),
            card("connect-mcp", "setup"),
            card("link-repository", "setup"),
          ],
          agents: AGENTS,
          cases: { items: CASES.items.slice(0, 4) },
          activity: ACTIVITY,
        },
        waiting: [],
      };
    case "developer":
      return {
        home: {
          ...base(role("developer"), TODAY),
          cards: [
            FAILED_DEPLOY,
            RECONNECT,
            card("add-missing-secret", "broken", {
              id: "add-missing-secret:a3",
              agent: { id: "a3", slug: "kyc-review" },
              name: "KYC_API_KEY",
            }),
            card("review-failed-cases", "broken", { count: 13 }),
          ],
          agents: AGENTS,
          cases: { items: CASES.items.slice(0, 4) },
          activity: ACTIVITY,
        },
        waiting: [],
      };
    case "new-operator":
      return {
        home: {
          ...base(role("operator"), TODAY),
          cards: [card("open-first-case", "setup")],
          cases: { items: CASES.items.slice(0, 4) },
        },
        waiting: [],
      };
    case "operator":
      return {
        home: {
          ...base(role("operator"), TODAY),
          cases: { items: CASES.items.slice(0, 4) },
        },
        waiting: WAITING,
      };
    case "viewer":
      return {
        home: {
          ...base(role("viewer"), TODAY),
          today: { ...TODAY, deploys: null },
          cases: CASES,
        },
        waiting: [],
      };
    case "multi-role":
      return {
        home: {
          ...base(role("developer", "operator"), TODAY),
          cards: [FAILED_DEPLOY, RECONNECT],
          agents: AGENTS,
          cases: { items: CASES.items.slice(0, 4) },
          activity: ACTIVITY,
        },
        waiting: [REVIEW, MENTION],
      };
    case "new-org-developer":
      return {
        home: {
          ...base(role("developer"), ZERO),
          cards: [
            card("install-cli", "setup"),
            card("deploy-template", "setup"),
            card("run-test-case", "setup"),
            card("connect-mcp", "setup"),
            card("link-repository", "setup"),
          ],
          deployed: false,
          agents: { total: 0, items: [] },
          cases: { items: [] },
          activity: EMPTY_ACTIVITY,
          setup: DEVELOPER_SETUP,
        },
        waiting: [],
      };
    case "new-org-developer-partial":
      return {
        home: {
          ...base(role("developer"), ZERO),
          deployed: true,
          agents: { total: 1, items: [] },
          cases: { items: [] },
          activity: EMPTY_ACTIVITY,
          setup: {
            ...DEVELOPER_SETUP,
            agent: INVOICES,
            cli: "dana@example.com",
          },
        },
        waiting: [],
      };
    case "empty":
      return {
        home: {
          ...base(role("owner"), TODAY),
          deployed: false,
          today: ZERO,
          agents: { total: 0, items: [] },
          cases: { items: [] },
          activity: EMPTY_ACTIVITY,
          members: NEW_MEMBERS,
        },
        waiting: [],
      };
  }
}
