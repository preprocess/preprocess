import type { ProductProperties } from "@preprocess/logs";

import { billingShown, type Billing } from "../billing/billing-types";
import type { InboxItem } from "../inbox/notification";
import { CLI_PUBLISHED } from "./cli-published";
import type { ApiHomeCard, HomeData, SetupCard } from "./home-api";

// The "To do" row (PRE-178, redesigned in PRE-180): what waits on the
// person, then what is broken, then first-time setup, at most four. Strings
// are Writing's (PLAT-82). The first card may carry the decision itself.

export type HomeCardName = ProductProperties<"home_card_clicked">["card"];

export type HomeCardIcon =
  | "approve"
  | "card"
  | "case"
  | "deploy"
  | "failed"
  | "guardrail"
  | "inbox"
  | "invite"
  | "license"
  | "lock"
  | "mention"
  | "plug"
  | "repository"
  | "rocket"
  | "secret"
  | "sync"
  | "terminal"
  | "test"
  | "users";

export type HomeCardLink = {
  readonly kind: "link";
  readonly label: string;
  readonly href: string;
};

export type HomeCardAction =
  HomeCardLink | { readonly kind: "copy"; readonly command: string };

/** What the first card shows of the decision. */
export type HomeCardDetail =
  | {
      readonly kind: "rows";
      readonly rows: readonly {
        readonly label: string;
        readonly value: string;
      }[];
    }
  | { readonly kind: "log"; readonly lines: readonly string[] };

export type HomeCardView = {
  readonly id: string;
  readonly name: HomeCardName;
  readonly icon: HomeCardIcon;
  readonly title: string;
  readonly line: string | null;
  /** When it started waiting, if known. */
  readonly at: string | null;
  readonly action: HomeCardAction;
  /** The decision, shown only when this is the first card. */
  readonly detail: {
    readonly body: HomeCardDetail | null;
    readonly primary: HomeCardLink;
    readonly secondary: HomeCardLink;
  } | null;
  /** First-time cards can be dismissed. */
  readonly dismiss: SetupCard | null;
};

export const MAX_CARDS = 4;

const link = (label: string, href: string): HomeCardLink => ({
  kind: "link",
  label,
  href,
});

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : many.replace("{n}", String(count));

const enc = encodeURIComponent;

const OPEN_INBOX = link("Open Inbox", "/inbox");

/** "4h", "12m", "1d": how long something has waited. */
export const age = (iso: string, now = Date.now()) => {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};

const caseHref = (item: InboxItem) =>
  item.link?.kind === "case"
    ? `/agents/${enc(item.link.agentId)}/cases/${enc(item.link.caseId)}`
    : `/inbox?item=${enc(item.id)}`;

const agentOf = (item: InboxItem) =>
  item.link?.kind === "case" || item.link?.kind === "agent"
    ? item.link.agentId
    : item.link?.kind === "guardrail"
      ? item.link.agentSlug
      : null;

const joined = (...parts: readonly (string | null | undefined)[]) =>
  parts.filter(Boolean).join(" · ") || null;

const valueOf = (item: InboxItem, label: string) =>
  item.details?.find((d) => d.label === label)?.value ?? null;

/** The inbox's labelled facts, less the ones the card names elsewhere. */
const rows = (item: InboxItem, skip: readonly string[]) => {
  const shown = (item.details ?? []).filter((d) => !skip.includes(d.label));
  return shown.length ? ({ kind: "rows", rows: shown } as const) : null;
};

const caseName = (item: InboxItem) =>
  (item.kind === "assignment" ? item.summary : item.title) || "Untitled case";

function waitingCard(item: InboxItem): HomeCardView {
  const base = { id: `inbox:${item.id}`, at: item.createdAt, dismiss: null };
  const open = link("Review", caseHref(item));
  const decide = (body: HomeCardDetail | null) => ({
    body,
    primary: open,
    secondary: OPEN_INBOX,
  });
  switch (item.kind) {
    case "approval": {
      const target =
        valueOf(item, "Tool") ?? valueOf(item, "Field") ?? "case completion";
      return {
        ...base,
        name: "approve_request",
        icon: "approve",
        title: item.summary
          ? `Approve ${target} on ${item.summary}`
          : `Approve ${target}`,
        line: agentOf(item),
        action: open,
        detail: decide(rows(item, ["Tool", "Field"])),
      };
    }
    case "guardrail": {
      const by = valueOf(item, "Requested by");
      const review = link("Review", `/inbox?item=${enc(item.id)}`);
      return {
        ...base,
        name: "approve_guardrail",
        icon: "guardrail",
        title: "Approve guardrail change",
        line: joined(agentOf(item), by && `requested by ${by}`),
        action: review,
        detail: {
          body: rows(item, ["Requested by"]),
          primary: review,
          secondary: OPEN_INBOX,
        },
      };
    }
    case "mention": {
      const from = valueOf(item, "From");
      return {
        ...base,
        name: "reply_to_mention",
        icon: "mention",
        title: from
          ? `Reply to ${from}`
          : `Reply to ${item.group ?? "your group"} mention`,
        line: item.summary || agentOf(item),
        action: link("Reply", caseHref(item)),
        detail: null,
      };
    }
    case "memory":
      return {
        ...base,
        name: "review_memory",
        icon: "case",
        title: "Review memory proposal",
        line: agentOf(item),
        action: open,
        detail: decide(rows(item, [])),
      };
    default:
      return {
        ...base,
        name: "review_case",
        icon: "inbox",
        title: `Review ${caseName(item)}`,
        line: joined(agentOf(item), valueOf(item, "Waiting on")),
        action: open,
        detail: decide(rows(item, [])),
      };
  }
}

function apiCard(card: ApiHomeCard, origin: string): HomeCardView {
  const agent = card.agent?.slug ?? "";
  const base = {
    id: card.id,
    name: card.card.replaceAll("-", "_") as HomeCardName,
    line: null,
    at: null,
    detail: null,
    dismiss: card.kind === "setup" ? (card.card as SetupCard) : null,
  };
  switch (card.card) {
    case "fix-failed-deploy": {
      const deploy = card.deploy;
      const deploys = link("Open deploy", `/agents/${enc(agent)}/deployments`);
      return {
        ...base,
        icon: "deploy",
        title: `Fix failed deploy on ${agent}`,
        at: deploy?.at ?? null,
        line: deploy
          ? joined(
              `build failed ${age(deploy.at)} ago`,
              deploy.by && `pushed by ${deploy.by}`,
            )
          : null,
        action: deploys,
        detail: {
          body: deploy?.log.length ? { kind: "log", lines: deploy.log } : null,
          primary: deploys,
          secondary: link(
            "View logs",
            `/agents/${enc(agent)}/observability?tab=logs`,
          ),
        },
      };
    }
    case "reconnect-mcp":
      return {
        ...base,
        icon: "plug",
        title: `Reconnect ${card.name ?? ""}`,
        line: "MCP server · token expired",
        action: link("Reconnect", "/settings/organization/integrations"),
      };
    case "add-missing-secret":
      return {
        ...base,
        icon: "secret",
        title: `Add missing secret ${card.name ?? ""}`,
        line: agent || null,
        action: link("Add secret", "/settings/organization/secrets"),
      };
    case "review-failed-cases":
      return {
        ...base,
        icon: "failed",
        title: plural(
          card.count ?? 0,
          "Review 1 failed case",
          "Review {n} failed cases",
        ),
        line: "Today",
        action: link("Open cases", "/cases?status=failed"),
      };
    case "review-eval-regression":
      return {
        ...base,
        icon: "test",
        title: "Review evaluation regression",
        line: agent,
        action: link("Open evaluations", `/agents/${enc(agent)}/evaluations`),
      };
    case "fix-directory-sync":
      return {
        ...base,
        icon: "sync",
        title: "Fix directory sync",
        line: plural(card.count ?? 0, "1 removed group", "{n} removed groups"),
        action: link(
          "Review groups",
          "/settings/organization/identity?tab=directory-sync",
        ),
      };
    case "renew-license": {
      const at = card.at ? new Date(card.at) : null;
      const when = at?.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
      return {
        ...base,
        icon: "license",
        title: "Renew license",
        line: when
          ? `${at!.getTime() < Date.now() ? "Expired" : "Expires"} ${when}`
          : null,
        action: link("Upload key", "/settings/organization/license"),
      };
    }
    case "review-invitations":
      return {
        ...base,
        icon: "invite",
        title: "Review pending invitations",
        line: `${card.count ?? 0} waiting`,
        action: link("Review", "/settings/organization/members"),
      };
    case "deploy-first-agent":
      return {
        ...base,
        icon: "rocket",
        title: "Deploy your first agent",
        action: link("Open agents", "/agents"),
      };
    case "invite-team":
      return {
        ...base,
        icon: "invite",
        title: "Invite your team",
        action: link("Invite people", "/settings/organization/members"),
      };
    case "create-group":
      return {
        ...base,
        icon: "users",
        title: "Create a group",
        action: link("Create group", "/settings/organization/groups"),
      };
    case "add-payment-method":
      return {
        ...base,
        icon: "card",
        title: "Add a payment method",
        action: link("Add card", "/settings/organization/billing"),
      };
    case "set-up-sso":
      return {
        ...base,
        icon: "lock",
        title: "Set up SSO",
        action: link("Set up", "/settings/organization/identity?tab=sso"),
      };
    case "install-cli":
      return {
        ...base,
        icon: "terminal",
        title: "Install the CLI",
        action: {
          kind: "copy",
          command: `npm install -g @preprocess/cli && preprocess login --api ${origin}`,
        },
      };
    case "deploy-template":
      return {
        ...base,
        icon: "rocket",
        title: "Deploy a template agent",
        action: {
          kind: "copy",
          command:
            "preprocess init my-agent && cd my-agent && npm install && preprocess deploy",
        },
      };
    case "run-test-case":
      return {
        ...base,
        icon: "test",
        title: "Run a test case",
        action: link("Open agents", "/agents"),
      };
    case "connect-mcp":
      return {
        ...base,
        icon: "plug",
        title: "Connect an MCP server",
        action: link("Connect", "/settings/organization/integrations"),
      };
    case "link-repository":
      return {
        ...base,
        icon: "repository",
        title: "Link a repository",
        action: link(
          "Connect GitHub",
          "/settings/organization/integrations#github",
        ),
      };
    case "open-first-case":
      return {
        ...base,
        icon: "case",
        title: "Open your first case",
        action: link("Open cases", "/cases"),
      };
  }
}

const PAYMENT_CARD: ApiHomeCard = {
  id: "add-payment-method",
  card: "add-payment-method",
  kind: "setup",
  agent: null,
  name: null,
  count: null,
  at: null,
  deploy: null,
};

/**
 * Every card for the person, in order. Billing is undefined while it loads:
 * the payment cards wait for it, the rest don't. "Deploy your first agent"
 * lives in the hero while no agent is deployed.
 */
export function homeCards(
  home: HomeData,
  waiting: readonly InboxItem[],
  billing: Billing | null | undefined,
  origin: string,
): HomeCardView[] {
  const ownsBilling = home.roles.owner && billing && billingShown(billing);
  const paying =
    ownsBilling && billing.plan !== "enterprise" && billing.plan !== "internal";
  const broken = home.cards.filter((c) => c.kind === "broken");
  const setup = home.cards.filter(
    (c) =>
      c.kind === "setup" &&
      (home.deployed || c.card !== "deploy-first-agent") &&
      (CLI_PUBLISHED ||
        (c.card !== "install-cli" && c.card !== "deploy-template")),
  );
  const needsCard =
    paying &&
    !billing.started &&
    !home.dismissed.includes("add-payment-method");

  const queued =
    waiting.length > MAX_CARDS
      ? [
          ...waiting.slice(0, MAX_CARDS - 1).map(waitingCard),
          {
            id: "inbox:all",
            name: "see_inbox",
            icon: "inbox",
            title: `See all ${waiting.length} in Inbox`,
            line: null,
            at: null,
            action: OPEN_INBOX,
            detail: null,
            dismiss: null,
          } satisfies HomeCardView,
        ]
      : waiting.map(waitingCard);

  return [
    ...queued,
    ...(ownsBilling && billing.pastDue
      ? [
          {
            id: "fix-failed-payment",
            name: "fix_failed_payment",
            icon: "card",
            title: "Fix failed payment",
            line: null,
            at: null,
            action: link("Update card", "/settings/organization/billing"),
            detail: null,
            dismiss: null,
          } satisfies HomeCardView,
        ]
      : []),
    ...broken.map((c) => apiCard(c, origin)),
    // The payment card goes where the spec lists it: before single sign-on.
    ...setup
      .flatMap((c) =>
        needsCard && c.card === "set-up-sso" ? [PAYMENT_CARD, c] : [c],
      )
      .concat(
        needsCard && !setup.some((c) => c.card === "set-up-sso")
          ? [PAYMENT_CARD]
          : [],
      )
      .map((c) => apiCard(c, origin)),
  ];
}
