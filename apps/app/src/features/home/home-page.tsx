import { badgeColors } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { Skeleton } from "@preprocess/ui/components/skeleton";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import type { IconComponent } from "@preprocess/ui/lib/icon-context";
import {
  ArrowUpRight,
  BadgeCheck,
  Check,
  ChevronRight,
  Code,
  Coins,
  Copy,
  CreditCard,
  FlaskConical,
  Folder4,
  Gauge,
  Inbox,
  Key,
  Lock,
  MessageCircle,
  OctagonXIcon,
  OrbitSparkle,
  Plug,
  RefreshCw,
  Rocket,
  Shield,
  Terminal,
  TriangleAlertIcon,
  UserPlus,
  Users,
  X,
} from "@preprocess/ui/lib/icons";
import { spring } from "@preprocess/ui/lib/springs";
import { cn } from "@preprocess/ui/lib/utils";
import { getRouteApi } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState, type ReactNode } from "react";

import {
  AgentsArt,
  CasesArt,
  InboxListArt,
  LogsArt,
} from "../../components/empty-art";
import { AssigneeStack } from "../agent-cases/assignee-stack";
import type { CaseStatus } from "../agent-cases/case";
import { CaseStatusIcon } from "../agent-cases/case-status-icon";
import { useOrganizationId } from "../auth/auth-context";
import { useOrganizations } from "../organizations/organizations-context";
import { useBilling, useBillingUsage } from "../billing/billing-api";
import {
  creditsUsd,
  nextMonthStart,
  shortDate,
  usd,
} from "../billing/billing-format";
import { billingShown, type Billing } from "../billing/billing-types";
import type { InboxItem } from "../inbox/notification";
import { captureProductEvent } from "../monitoring/posthog";
import { dismissHomeCard, type HomeData, type HomeLoad } from "./home-api";
import {
  age,
  homeCards,
  MAX_CARDS,
  type HomeCardDetail,
  type HomeCardIcon,
  type HomeCardView,
} from "./home-cards";
import { CLI_PUBLISHED } from "./cli-published";
import { HomeHero, pulseFor } from "./home-hero";
import { AppLink } from "./home-link";

// Home (PRE-178, redesigned in PRE-180 to Design's direction A): the hero
// with today's pulse, up to four things to do, and previews of the pages
// this person uses. Every block is something to do or a page to open.

type Tile =
  "inbox" | "cases" | "agents" | "observability" | "billing" | "members";

const medium = { fontVariationSettings: fontWeights.medium };

const rootRoute = getRouteApi("__root__");

const SURFACE =
  "rounded-[24px] bg-surface-5 p-[18px] shadow-[var(--shadow-2)] sm:p-5";

const greetingFor = (isNew: boolean, firstName: string | null) =>
  `${isNew ? "Welcome" : "Welcome back"}${firstName ? `, ${firstName}` : ""}`;

export function HomePage({
  load,
  firstName,
}: Readonly<{ load: HomeLoad; firstName: string | null }>) {
  const { home, waiting } = load;
  const organizationId = useOrganizationId();
  const orgName = useOrganizations().find((o) => o.id === organizationId)?.name;
  const owner = home.roles.owner;
  const billing = useBilling();
  const usage = useBillingUsage(owner);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  const billingData = owner ? billing.data : null;
  const all = homeCards(home, waiting, billingData, origin).filter(
    (card) => !dismissed.includes(card.id),
  );
  const shown = all.slice(0, MAX_CARDS);
  const isNew = all.some((card) => card.dismiss !== null);

  const dismiss = (card: HomeCardView) => {
    if (!card.dismiss) return;
    captureProductEvent("home_card_dismissed", { card: card.name });
    setDismissed((ids) => [...ids, card.id]);
    void dismissHomeCard(organizationId, card.dismiss).catch(() =>
      setDismissed((ids) => ids.filter((id) => id !== card.id)),
    );
  };

  const rows = previewRows(
    home,
    owner &&
      (billing.isPending || (!!billing.data && billingShown(billing.data))),
  );
  const counts = {
    running: home.today?.running ?? 0,
    done: home.today?.done ?? 0,
    waiting: waiting.length,
    failed: home.today?.failed ?? 0,
    deploys: home.today?.deploys ?? 0,
  };

  const manager = owner || home.roles.admin;
  if (!home.deployed && (manager || home.roles.developer)) {
    const setup = manager
      ? all
          .filter((card) => SETUP_ORDER.includes(card.name))
          .sort(
            (x, y) => SETUP_ORDER.indexOf(x.name) - SETUP_ORDER.indexOf(y.name),
          )
      : [];
    const total =
      2 +
      (billingData &&
      billingShown(billingData) &&
      billingData.plan !== "enterprise" &&
      billingData.plan !== "internal"
        ? 1
        : 0) +
      (home.members?.sso ? 1 : 0);
    const credits = billingData?.credits
      ? usd(
          creditsUsd(billingData.credits.remaining - billingData.credits.owed),
        )
      : null;
    const seats = home.members?.seats;
    const lineOf = (card: HomeCardView) =>
      card.name === "invite_team" && seats
        ? seats.limit === null
          ? null
          : `${seats.used} of ${seats.limit} ${seats.limit === 1 ? "seat" : "seats"}`
        : card.name === "add_payment_method" && credits
          ? `${credits} in credits`
          : card.line;
    return (
      <HomeFrame>
        <HomeHero
          counts={counts}
          greeting={greetingFor(true, firstName)}
          pulse={pulseFor(home.roles)}
          zero
        />
        <StartAgent codeFirst={!manager} origin={origin} />
        {setup.length > 0 ? (
          <TodoSection
            count={`${Math.max(0, total - setup.length)} of ${total} done`}
            title={orgName ? `Set up ${orgName}` : "Set up your organization"}
          >
            <TodoRow
              cards={setup.map((card, position) => ({
                id: card.id,
                node: (
                  <TodoCard
                    card={{ ...card, line: lineOf(card) }}
                    first={false}
                    onDismiss={() => dismiss(card)}
                    onUse={() =>
                      captureProductEvent("home_card_clicked", {
                        card: card.name,
                        position,
                      })
                    }
                  />
                ),
              }))}
              detailed={false}
            />
          </TodoSection>
        ) : null}
      </HomeFrame>
    );
  }

  return (
    <HomeFrame>
      <HomeHero
        counts={counts}
        greeting={greetingFor(isNew, firstName)}
        pulse={pulseFor(home.roles)}
        zero={!home.deployed}
      />
      {shown.length > 0 ? (
        <TodoSection count={shown.length} title="To do">
          <TodoRow
            cards={shown.map((card, position) => ({
              id: card.id,
              node: (
                <TodoCard
                  card={card}
                  first={position === 0}
                  onDismiss={() => dismiss(card)}
                  onUse={() =>
                    captureProductEvent("home_card_clicked", {
                      card: card.name,
                      position,
                    })
                  }
                />
              ),
            }))}
            detailed={!!shown[0]?.detail}
          />
        </TodoSection>
      ) : null}
      {rows.length > 0 ? (
        <section aria-label="Previews" className={PREVIEWS}>
          {rows.map((row) => (
            <div className={ROW} key={row.map((t) => t.tile).join()}>
              {row.map(({ tile, grow }) => (
                <PreviewTile
                  billing={billingData ?? null}
                  billingPending={
                    owner && (billing.isPending || usage.isPending)
                  }
                  grow={grow}
                  home={home}
                  key={tile}
                  nextInvoice={
                    usage.data ? nextMonthStart(usage.data.month) : null
                  }
                  solo={row.length === 1}
                  spentUsd={usage.data?.paidFromCreditsUsd ?? 0}
                  tile={tile}
                  waiting={waiting}
                />
              ))}
            </div>
          ))}
        </section>
      ) : null}
    </HomeFrame>
  );
}

function HomeFrame({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <ScrollArea
      className="min-h-0 flex-1"
      viewportClassName="scroll-fade overscroll-none"
    >
      <div className="mx-auto flex w-full max-w-[1184px] flex-col gap-7 px-4 pt-4 pb-10 sm:px-6 lg:gap-10 lg:px-11 lg:pt-8">
        {children}
      </div>
    </ScrollArea>
  );
}

const PREVIEWS = "flex flex-col gap-3 lg:gap-4";
const ROW = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:gap-4";

function TodoSection({
  title,
  count,
  children,
}: Readonly<{ title: string; count: ReactNode; children: ReactNode }>) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 lg:gap-4">
      <h2 className="flex items-baseline gap-2" id={id}>
        <span className="text-title text-foreground" style={medium}>
          {title}
        </span>
        <span className="text-caption tabular-nums text-muted-foreground">
          {count}
        </span>
      </h2>
      {children}
    </section>
  );
}

/**
 * Desktop: one row, the detailed first card twice as wide. Narrower: the
 * first card full width, the rest a horizontal scroll row.
 */
function TodoRow({
  cards,
  detailed,
}: Readonly<{
  cards: readonly { id: string; node: ReactNode }[];
  detailed: boolean;
}>) {
  const [first, ...rest] = cards;
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:gap-4">
      <AnimatePresence initial={false} mode="popLayout">
        {cards.map((card, i) => (
          <motion.div
            animate={{ opacity: 1, scale: 1 }}
            className={cn(
              "hidden min-w-0 lg:flex",
              i === 0 && detailed ? "lg:flex-[2]" : "lg:flex-1",
            )}
            exit={{ opacity: 0, scale: 0.97, transition: spring.moderate.exit }}
            initial={{ opacity: 0, scale: 0.97 }}
            key={card.id}
            layout
            transition={spring.moderate}
          >
            {card.node}
          </motion.div>
        ))}
      </AnimatePresence>
      <div className="flex lg:hidden">{first?.node}</div>
      {rest.length > 0 ? (
        <ScrollArea
          className="w-0 min-w-[calc(100%+1rem)] sm:min-w-[calc(100%+1.5rem)] lg:hidden"
          orientation="horizontal"
          viewportClassName="pb-2"
        >
          <div className="flex w-max gap-3 pr-4 sm:pr-6">
            {rest.map((card) => (
              <div className="flex w-[260px]" key={card.id}>
                {card.node}
              </div>
            ))}
          </div>
        </ScrollArea>
      ) : null}
    </div>
  );
}

const CARD_ICON: Record<HomeCardIcon, IconComponent> = {
  approve: BadgeCheck,
  card: CreditCard,
  case: Folder4,
  deploy: TriangleAlertIcon,
  failed: OctagonXIcon,
  guardrail: Shield,
  inbox: Inbox,
  invite: UserPlus,
  license: Lock,
  lock: Lock,
  mention: MessageCircle,
  plug: Plug,
  repository: Code,
  rocket: Rocket,
  secret: Key,
  sync: RefreshCw,
  terminal: Terminal,
  test: FlaskConical,
  users: Users,
};

function IconTile({ icon }: Readonly<{ icon: HomeCardIcon }>) {
  const Icon = CARD_ICON[icon];
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] home-tint text-foreground">
      <Icon aria-hidden="true" className="size-4" strokeWidth={1.15} />
    </span>
  );
}

function CardButton({
  label,
  href,
  primary,
  onUse,
}: Readonly<{
  label: string;
  href: string;
  primary?: boolean;
  onUse: () => void;
}>) {
  return (
    <Button
      onClick={onUse}
      render={<AppLink href={href} />}
      size="compact"
      variant={primary ? "primary" : "secondary"}
    >
      {label}
    </Button>
  );
}

function TodoCard({
  card,
  first,
  onUse,
  onDismiss,
}: Readonly<{
  card: HomeCardView;
  first: boolean;
  onUse: () => void;
  onDismiss: () => void;
}>) {
  const detail = first ? card.detail : null;
  const when = card.at ? age(card.at) : null;
  const line = detail
    ? [card.line, card.name === "fix_failed_deploy" ? null : when]
        .filter(Boolean)
        .join(" · ")
    : card.line;
  return (
    <article className={cn(SURFACE, "flex w-full min-w-0 flex-col")}>
      <div className="flex items-start justify-between gap-2">
        <IconTile icon={card.icon} />
        {card.dismiss ? (
          <Button
            aria-label={`Dismiss ${card.title}`}
            className="-mt-1 -mr-1"
            onClick={onDismiss}
            size="icon-compact"
            variant="ghost"
          >
            <X strokeWidth={1.15} />
          </Button>
        ) : !detail && when ? (
          <span className="text-caption tabular-nums text-muted-foreground">
            {when}
          </span>
        ) : null}
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-col gap-0.5",
          detail ? "mt-5" : "mt-6 flex-1 justify-center",
        )}
      >
        <h3 className="text-subtitle text-foreground" style={medium}>
          {card.title}
        </h3>
        {line ? (
          <p className="truncate text-caption text-muted-foreground">{line}</p>
        ) : null}
      </div>
      {detail?.body ? <CardDetail detail={detail.body} /> : null}
      <div
        className={cn("flex flex-wrap gap-2", detail ? "mt-auto pt-5" : "mt-4")}
      >
        {detail ? (
          <>
            <CardButton {...detail.primary} onUse={onUse} primary />
            <CardButton {...detail.secondary} onUse={onUse} />
          </>
        ) : card.action.kind === "link" ? (
          <CardButton {...card.action} onUse={onUse} />
        ) : (
          <CommandRow command={card.action.command} onCopy={onUse} />
        )}
      </div>
    </article>
  );
}

function CardDetail({ detail }: Readonly<{ detail: HomeCardDetail }>) {
  if (detail.kind === "rows")
    return (
      <dl className="mt-4 flex flex-col">
        {detail.rows.map((row) => (
          <div
            className="flex h-8 items-center justify-between gap-4 border-t border-border text-caption"
            key={row.label}
          >
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="truncate text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
    );
  return (
    <pre className="mt-4 flex w-0 min-w-full flex-col rounded-[12px] home-tint px-3 py-2.5 font-mono text-[12px] leading-4">
      {detail.lines.map((line, i) => {
        const [, label, rest] =
          /^(build|error|warn|exit)\s+(.*)$/.exec(line) ?? [];
        return (
          <span className="flex min-w-0 gap-3 py-0.5" key={i}>
            {label ? (
              <span
                className={cn(
                  "w-10 shrink-0",
                  label === "error"
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {label}
              </span>
            ) : null}
            <span className="min-w-0 truncate text-foreground">
              {label ? rest : line}
            </span>
          </span>
        );
      })}
    </pre>
  );
}

function CommandRow({
  command,
  onCopy,
  prompt = false,
}: Readonly<{ command: string; onCopy: () => void; prompt?: boolean }>) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className={cn(
        "home-tint flex w-0 min-w-full items-center gap-1 pr-0.5 pl-3",
        prompt ? "h-9 rounded-[12px]" : "h-8 rounded-full",
      )}
    >
      {prompt ? (
        <span
          aria-hidden="true"
          className="font-mono text-[12px] text-muted-foreground"
        >
          $
        </span>
      ) : null}
      <code
        className="min-w-0 flex-1 truncate bg-transparent font-mono text-[12px] text-foreground"
        title={command}
      >
        {command}
      </code>
      <Button
        aria-label={copied ? "Copied" : "Copy command"}
        onClick={() => {
          onCopy();
          void navigator.clipboard.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
        size="icon-compact"
        variant="ghost"
      >
        {copied ? <Check strokeWidth={1.15} /> : <Copy strokeWidth={1.15} />}
      </Button>
    </div>
  );
}

const SETUP_ORDER: readonly string[] = [
  "invite_team",
  "add_payment_method",
  "create_group",
  "set_up_sso",
];

/**
 * A new org's first step (Design, "New org: no agents yet"): deploy from
 * code. The "From a template" card waits for a templates API; the product
 * offers none yet.
 */
function StartAgent({
  origin,
  codeFirst,
}: Readonly<{ origin: string; codeFirst: boolean }>) {
  const { docsUrl } = rootRoute.useLoaderData({ select: (d) => d.helpLinks });
  const use =
    (
      card:
        "install_cli" | "deploy_template" | "link_repository" | "connect_mcp",
      position: number,
    ) =>
    () =>
      captureProductEvent("home_card_clicked", { card, position });
  return (
    <section
      aria-labelledby="home-start"
      className="flex flex-col gap-3 lg:gap-4"
      data-code-first={codeFirst || undefined}
    >
      <h2 className="text-title text-foreground" id="home-start" style={medium}>
        Start an agent
      </h2>
      <div className={cn(SURFACE, "flex flex-col gap-4")}>
        <div className="flex items-center gap-2 text-foreground">
          <Terminal
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.15}
          />
          <h3 className="text-subtitle" style={medium}>
            From code
          </h3>
        </div>
        {CLI_PUBLISHED ? (
          <div className="flex flex-col gap-2">
            <CommandRow
              command={`npm install -g @preprocess/cli && preprocess login --api ${origin}`}
              onCopy={use("install_cli", 0)}
              prompt
            />
            <CommandRow
              command="preprocess init my-agent && cd my-agent && npm install && preprocess deploy"
              onCopy={use("deploy_template", 1)}
              prompt
            />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {!CLI_PUBLISHED && docsUrl ? (
            <Button
              render={
                <a
                  href={`${docsUrl}/quickstart`}
                  rel="noopener noreferrer"
                  target="_blank"
                />
              }
              size="compact"
              trailingIcon={ArrowUpRight}
              variant="secondary"
            >
              Read the quickstart
            </Button>
          ) : null}
          <Button
            onClick={use("link_repository", 2)}
            render={
              <AppLink href="/settings/organization/integrations#github" />
            }
            size="compact"
            variant="secondary"
          >
            Link a repository
          </Button>
          <Button
            onClick={use("connect_mcp", 3)}
            render={<AppLink href="/settings/organization/integrations" />}
            size="compact"
            variant="ghost"
          >
            Connect an MCP server
          </Button>
        </div>
      </div>
    </section>
  );
}

type Slot = { readonly tile: Tile; readonly grow: number };

// The previews per person (Design's handoff, "Previews"): rows whose tiles
// share the width in the drawn proportions.
function previewRows(home: HomeData, billing: boolean): Slot[][] {
  const { roles } = home;
  const builds = roles.developer || roles.owner || roles.admin;
  const has = (tile: Tile) =>
    tile === "inbox"
      ? true
      : tile === "billing"
        ? billing
        : home[tile === "observability" ? "activity" : tile] !== null;
  const row = (...slots: [Tile, number][]) =>
    slots.flatMap(([tile, grow]) => (has(tile) ? [{ tile, grow }] : []));
  const rows =
    roles.operator && builds
      ? [
          row(["inbox", 1], ["cases", 1]),
          row(["agents", 640], ["observability", 440]),
        ]
      : roles.operator
        ? [row(["inbox", 1], ["cases", 1])]
        : home.members
          ? home.agents?.items.length
            ? [
                row(["cases", 640], ["observability", 440]),
                row(["agents", 520], ["billing", 272], ["members", 272]),
              ]
            : [
                row(["agents", 640], ["cases", 440]),
                row(["observability", 520], ["billing", 272], ["members", 272]),
              ]
          : roles.developer
            ? [row(["agents", 640], ["observability", 440]), row(["cases", 1])]
            : [row(["cases", 1])];
  return rows.filter((r) => r.length > 0);
}

const TILE: Record<Tile, { label: string; icon: IconComponent; href: string }> =
  {
    inbox: { label: "Inbox", icon: Inbox, href: "/inbox" },
    cases: { label: "Cases", icon: Folder4, href: "/cases" },
    agents: { label: "Agents", icon: OrbitSparkle, href: "/agents" },
    observability: {
      label: "Observability",
      icon: Gauge,
      href: "/settings/organization/observability",
    },
    billing: {
      label: "Billing",
      icon: Coins,
      href: "/settings/organization/billing",
    },
    members: {
      label: "Members and groups",
      icon: Users,
      href: "/settings/organization/members",
    },
  };

const EMPTY_TILE: Record<
  Tile,
  { art: ReactNode; title: string; action: string | null } | null
> = {
  inbox: {
    art: <InboxListArt />,
    title: "Nothing waiting on you",
    action: null,
  },
  cases: { art: <CasesArt />, title: "No cases yet", action: null },
  agents: {
    art: <AgentsArt />,
    title: "No agents yet",
    action: "Deploy an agent",
  },
  observability: { art: <LogsArt />, title: "No cases today", action: null },
  billing: null,
  members: null,
};

function TileFrame({
  grow,
  solo,
  className,
  children,
}: Readonly<{
  grow: number;
  solo: boolean;
  className?: string;
  children: ReactNode;
}>) {
  return (
    <div
      className={cn(
        SURFACE,
        "relative flex min-w-0 flex-col gap-4",
        solo && "sm:col-span-2",
        className,
      )}
      style={{ flex: `${grow} 1 0` }}
    >
      {children}
    </div>
  );
}

function TileHeader({
  tile,
  chevron,
}: Readonly<{ tile: Tile; chevron: boolean }>) {
  const { label, icon: Icon } = TILE[tile];
  return (
    <div className="flex items-center gap-2 text-foreground">
      <Icon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.15}
      />
      <span className="min-w-0 flex-1 truncate text-subtitle" style={medium}>
        {label}
      </span>
      {tile === "observability" ? (
        <span className="text-caption text-muted-foreground">Today</span>
      ) : null}
      {chevron ? (
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.15}
        />
      ) : null}
    </div>
  );
}

type TileProps = {
  readonly tile: Tile;
  readonly grow: number;
  readonly solo: boolean;
  readonly home: HomeData;
  readonly waiting: readonly InboxItem[];
  readonly billing: Billing | null;
  readonly billingPending: boolean;
  readonly spentUsd: number;
  readonly nextInvoice: string | null;
};

function PreviewTile(props: TileProps) {
  const { tile, grow, solo } = props;
  const body = tileBody(props);
  const open = () => captureProductEvent("home_tile_opened", { tile });
  if (body === EMPTY) {
    const empty = EMPTY_TILE[tile]!;
    return (
      <TileFrame grow={grow} solo={solo}>
        <TileHeader chevron tile={tile} />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-6 text-center">
          <span className="[&_svg]:size-[120px]">{empty.art}</span>
          <span className="text-body text-foreground">{empty.title}</span>
          {empty.action ? (
            <Button
              className="relative z-[1]"
              onClick={open}
              render={<AppLink href={TILE[tile].href} />}
              size="compact"
              variant="secondary"
            >
              {empty.action}
            </Button>
          ) : null}
        </div>
        <AppLink
          aria-label={TILE[tile].label}
          className="absolute inset-0 rounded-[24px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href={TILE[tile].href}
          onClick={open}
        />
      </TileFrame>
    );
  }
  return (
    <TileFrame grow={grow} solo={solo}>
      <TileHeader chevron tile={tile} />
      <div className="flex min-w-0 flex-1 flex-col">{body}</div>
      <AppLink
        aria-label={TILE[tile].label}
        className="absolute inset-0 rounded-[24px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        href={TILE[tile].href}
        onClick={open}
      />
    </TileFrame>
  );
}

function ListRow({
  lead,
  label,
  meta,
  trail,
}: Readonly<{
  lead: ReactNode;
  label: string;
  meta?: string;
  trail: ReactNode;
}>) {
  return (
    <div className="flex min-h-10 min-w-0 items-center gap-3 border-t border-border lg:min-h-11">
      {lead}
      <span
        className="min-w-0 flex-1 truncate text-body text-foreground sm:w-[30%] sm:flex-none"
        title={label}
      >
        {label}
      </span>
      {meta ? (
        <span className="hidden min-w-0 flex-1 truncate text-caption text-muted-foreground sm:block">
          {meta}
        </span>
      ) : null}
      <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
        {trail}
      </span>
    </div>
  );
}

const caseStatus = (status: string): CaseStatus =>
  status === "waiting" || status === "halted"
    ? "Waiting"
    : status === "queued" || status === "running"
      ? "Active"
      : "Done";

const DEPLOY: Record<string, { label: string; color: string }> = {
  ready: { label: "Ready", color: badgeColors.green },
  building: { label: "Building", color: badgeColors.blue },
  waiting: { label: "Waiting", color: badgeColors.yellow },
  failed: { label: "Failed", color: badgeColors.red },
};

function StatusDot({ color }: Readonly<{ color: string }>) {
  return (
    <span
      aria-hidden="true"
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: color }}
    />
  );
}

function Legend({
  items,
}: Readonly<{
  items: readonly { label: string; color: string; value: number }[];
}>) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 sm:gap-x-4">
      {items.map((item) => (
        <span
          className="flex items-center gap-1.5 text-caption text-muted-foreground"
          key={item.label}
        >
          <StatusDot color={item.color} />
          {item.label}
          <span className="tabular-nums text-foreground">
            {item.value.toLocaleString("en-US")}
          </span>
        </span>
      ))}
    </div>
  );
}

const STATUS_SERIES = [
  { key: "running", label: "Running", color: "var(--info)" },
  { key: "waiting", label: "Waiting", color: "var(--warning)" },
  { key: "done", label: "Done", color: "var(--success)" },
  { key: "failed", label: "Failed", color: "var(--destructive)" },
] as const;

function StatusBar({
  today,
}: Readonly<{ today: NonNullable<HomeData["today"]> }>) {
  const total = STATUS_SERIES.reduce((sum, s) => sum + today[s.key], 0);
  return (
    <div className="flex flex-col gap-2.5">
      {total > 0 ? (
        <div aria-hidden="true" className="flex h-1.5 gap-1">
          {STATUS_SERIES.filter((s) => today[s.key] > 0).map((s) => (
            <span
              className="min-w-1.5 rounded-full"
              key={s.key}
              style={{ background: s.color, flex: `${today[s.key]} 1 0` }}
            />
          ))}
        </div>
      ) : null}
      <Legend
        items={STATUS_SERIES.map((s) => ({ ...s, value: today[s.key] }))}
      />
    </div>
  );
}

function Sparkline({ values }: Readonly<{ values: readonly number[] }>) {
  const max = Math.max(1, ...values);
  const points = values
    .map(
      (v, i) =>
        `${(i / Math.max(1, values.length - 1)) * 100},${18 - (v / max) * 16}`,
    )
    .join(" ");
  return (
    <svg
      aria-hidden="true"
      className="hidden h-5 w-[132px] shrink-0 text-muted-foreground sm:block"
      preserveAspectRatio="none"
      viewBox="0 0 100 20"
    >
      <polyline
        fill="none"
        points={points}
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

const EMPTY = Symbol("empty");

function tileBody({
  tile,
  home,
  waiting,
  billing,
  billingPending,
  spentUsd,
  nextInvoice,
}: TileProps): ReactNode | typeof EMPTY {
  switch (tile) {
    case "inbox":
      if (!waiting.length) return EMPTY;
      return waiting
        .slice(0, 3)
        .map((item) => (
          <ListRow
            key={item.id}
            label={
              (item.kind === "assignment" ? item.summary : item.title) ||
              "Untitled case"
            }
            lead={<CaseStatusIcon status="Waiting" />}
            meta={
              item.link?.kind === "case" || item.link?.kind === "agent"
                ? item.link.agentId
                : undefined
            }
            trail={age(item.createdAt)}
          />
        ));
    case "cases": {
      const items = home.cases?.items ?? [];
      if (!items.length) return EMPTY;
      return (
        <div className="flex flex-col gap-4">
          {home.today ? <StatusBar today={home.today} /> : null}
          <div className="flex flex-col">
            {items.map((item) => (
              <ListRow
                key={item.id}
                label={item.title ?? item.id}
                lead={<CaseStatusIcon status={caseStatus(item.status)} />}
                meta={item.agent.slug}
                trail={age(item.updatedAt)}
              />
            ))}
          </div>
        </div>
      );
    }
    case "agents": {
      const items = home.agents?.items ?? [];
      if (!items.length) return EMPTY;
      return items.map((agent) => (
        <div
          className="flex min-h-10 min-w-0 items-center gap-3 border-t border-border lg:min-h-12"
          key={agent.slug}
        >
          <StatusDot
            color={agent.live ? DEPLOY[agent.status].color : badgeColors.yellow}
          />
          <span className="min-w-0 flex-1 truncate text-body text-foreground">
            {agent.slug}
          </span>
          {agent.hours.some(Boolean) ? (
            <Sparkline values={agent.hours} />
          ) : null}
          <span className="w-16 shrink-0 text-right text-caption text-foreground">
            {agent.live ? DEPLOY[agent.status].label : "Not live"}
          </span>
        </div>
      ));
    }
    case "observability": {
      const hours = home.activity?.hours ?? [];
      const total = (key: "started" | "done" | "failed") =>
        hours.reduce((sum, hour) => sum + hour[key], 0);
      if (!total("started") && !total("done") && !total("failed")) return EMPTY;
      return (
        <Activity
          hours={hours}
          totals={{
            started: total("started"),
            done: total("done"),
            failed: total("failed"),
          }}
        />
      );
    }
    case "billing": {
      if (billingPending || !billing) return <TileLines lines={[70, 90]} />;
      const balance = billing.credits
        ? creditsUsd(billing.credits.remaining - billing.credits.owed)
        : 0;
      const ratio = balance + spentUsd > 0 ? balance / (balance + spentUsd) : 0;
      return (
        <div className="flex flex-col gap-3">
          <span
            className="text-title tabular-nums text-foreground"
            style={medium}
          >
            {`${usd(balance)} in credits`}
          </span>
          <div
            aria-hidden="true"
            className="h-1.5 w-full overflow-hidden rounded-full home-tint"
          >
            <div
              className="h-full rounded-full bg-foreground"
              style={{ width: `${Math.min(100, ratio * 100)}%` }}
            />
          </div>
          {nextInvoice ? (
            <span className="text-caption text-muted-foreground">
              {`Next invoice ${shortDate(nextInvoice)}`}
            </span>
          ) : null}
        </div>
      );
    }
    case "members": {
      const members = home.members!;
      const { used, limit } = members.seats;
      const more = members.count - members.people.length;
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <AssigneeStack
              assignees={members.people.map((person) => ({
                ...person,
                email: "",
                groups: [],
              }))}
              max={5}
            />
            {more > 0 ? (
              <span className="text-caption tabular-nums text-muted-foreground">
                {`+${more}`}
              </span>
            ) : null}
          </div>
          <span
            className="text-title tabular-nums text-foreground"
            style={medium}
          >
            {limit === null
              ? used === 1
                ? "1 seat"
                : `${used} seats`
              : `${used} of ${limit} ${limit === 1 ? "seat" : "seats"}`}
          </span>
          <span className="text-caption tabular-nums text-muted-foreground">
            {members.groups === 1 ? "1 group" : `${members.groups} groups`}
          </span>
        </div>
      );
    }
  }
}

const SERIES = [
  { key: "started", label: "Started", color: "var(--info)" },
  { key: "done", label: "Done", color: "var(--success)" },
  { key: "failed", label: "Failed", color: "var(--destructive)" },
] as const;

function Activity({
  hours,
  totals,
}: Readonly<{
  hours: NonNullable<HomeData["activity"]>["hours"];
  totals: Record<"started" | "done" | "failed", number>;
}>) {
  const max = Math.max(
    1,
    ...hours.flatMap((hour) => [hour.started, hour.done, hour.failed]),
  );
  const width = 240;
  const height = 100;
  const x = (i: number) => (i / Math.max(1, hours.length - 1)) * width;
  const y = (value: number) => height - 1 - (value / max) * (height - 6);
  const step = x(1) - x(0);
  const line = (key: (typeof SERIES)[number]["key"]) =>
    hours
      .map((hour, i) =>
        i === 0
          ? `M${x(i)},${y(hour[key])}`
          : `C${x(i) - step / 2},${y(hours[i - 1][key])} ${x(i) - step / 2},${y(hour[key])} ${x(i)},${y(hour[key])}`,
      )
      .join(" ");
  return (
    <div className="flex flex-1 flex-col gap-4">
      <Legend items={SERIES.map((s) => ({ ...s, value: totals[s.key] }))} />
      <svg
        aria-hidden="true"
        className="h-[110px] w-full lg:h-auto lg:min-h-[110px] lg:flex-1"
        preserveAspectRatio="none"
        viewBox={`0 0 ${width} ${height}`}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            stroke="var(--border)"
            strokeDasharray="2 4"
            vectorEffect="non-scaling-stroke"
            x1={0}
            x2={width}
            y1={height * f}
            y2={height * f}
          />
        ))}
        <path
          d={`${line("started")} L${width},${height} L0,${height} Z`}
          fill="var(--info)"
          opacity={0.1}
        />
        {SERIES.map((series) => (
          <path
            d={line(series.key)}
            fill="none"
            key={series.key}
            stroke={series.color}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    </div>
  );
}

function TileLines({ lines }: Readonly<{ lines: readonly number[] }>) {
  return (
    <div className="flex flex-col gap-3 pt-1">
      {lines.map((width, i) => (
        <Skeleton
          className="h-3 rounded-full"
          key={i}
          style={{ width: `${width}%` }}
        />
      ))}
    </div>
  );
}

const SKELETON_ROWS = [
  [640, 440],
  [520, 272, 272],
] as const;

/** The page at its final size while it loads, so nothing jumps. */
export function HomeSkeleton({
  firstName,
}: Readonly<{ firstName: string | null }>) {
  return (
    <HomeFrame>
      <HomeHero
        counts={null}
        greeting={greetingFor(false, firstName)}
        pulse={pulseFor({
          owner: true,
          admin: false,
          developer: false,
          operator: false,
          viewer: false,
        })}
        zero={false}
      />
      <div className="flex flex-col gap-3 lg:gap-4">
        <Skeleton className="h-4 w-14 rounded-full" />
        <div className="flex flex-col gap-3 lg:flex-row lg:gap-4">
          {[0, 1, 2].map((i) => (
            <div
              className={cn(
                SURFACE,
                "flex flex-col lg:flex-1",
                i > 0 && "hidden lg:flex",
              )}
              key={i}
            >
              <Skeleton className="size-8 rounded-[10px]" />
              <Skeleton className="mt-6 h-3.5 w-1/2 rounded-full" />
              <Skeleton className="mt-2 h-3 w-1/3 rounded-full" />
              <Skeleton className="mt-5 h-7 w-20 rounded-full" />
            </div>
          ))}
        </div>
      </div>
      <div className={PREVIEWS}>
        {SKELETON_ROWS.map((row) => (
          <div className={ROW} key={row.join()}>
            {row.map((grow, i) => (
              <TileFrame
                className="min-h-48 lg:min-h-60"
                grow={grow}
                key={i}
                solo={false}
              >
                <div className="flex items-center gap-2">
                  <Skeleton className="size-4 rounded-full" />
                  <Skeleton className="h-3 w-[90px] rounded-full" />
                </div>
                <TileLines lines={[90, 70, 80, 60]} />
              </TileFrame>
            ))}
          </div>
        ))}
      </div>
    </HomeFrame>
  );
}
