import { Button } from "@preprocess/ui/components/button";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import type { IconComponent } from "@preprocess/ui/lib/icon-context";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Code,
  Compass,
  Copy,
  FileText,
  Plug,
  Rocket,
  Shield,
  Terminal,
  Users,
  X,
} from "@preprocess/ui/lib/icons";
import { cn } from "@preprocess/ui/lib/utils";
import { getRouteApi } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { useOrganizationId } from "../auth/auth-context";
import { useBilling } from "../billing/billing-api";
import { creditsUsd, usd } from "../billing/billing-format";
import type { Billing } from "../billing/billing-types";
import { captureProductEvent } from "../monitoring/posthog";
import { useOrganizations } from "../organizations/organizations-context";
import { CLI_PUBLISHED } from "./cli-published";
import { CommandRow } from "./home-command";
import type { HomeData, SetupCard, SetupStepKey } from "./home-api";
import type { HomeCardName } from "./home-cards";
import { AppLink } from "./home-link";
import { SetupOrbit } from "./setup-orbit";

// First-run setup (PRE-184, Design's "New org setup"): the hero is a setup
// meter with the current step and its action, the steps are a numbered
// checklist that ticks off and stays done, and "Helpful for setup" links
// published docs. Owners and Admins set up the organization; Developers get
// a code-first path. Strings are Writing's (PLAT-82).

const medium = { fontVariationSettings: fontWeights.medium };
const SURFACE = "rounded-[24px] bg-surface-5 shadow-[var(--shadow-2)]";
const PILL =
  "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-body outline-none focus-visible:ring-2 focus-visible:ring-[#fbf7f0]/60";

const rootRoute = getRouteApi("__root__");
const enc = encodeURIComponent;

type Link = { readonly label: string; readonly href: string };

export type SetupStep = {
  readonly key: SetupStepKey;
  readonly label: string;
  readonly done: boolean;
  /** What the done step produced, or the pending step's context. */
  readonly line: string | null;
  readonly action: Link | null;
  /** Done steps that open what they made. */
  readonly open: Link | null;
  readonly dismiss: SetupCard | null;
};

const EVENT: Record<SetupStepKey, HomeCardName> = {
  deploy: "deploy_first_agent",
  invite: "invite_team",
  payment: "add_payment_method",
  group: "create_group",
  sso: "set_up_sso",
  cli: "install_cli",
  case: "run_test_case",
};

const seatsLine = (seats: { used: number; limit: number | null }) =>
  seats.limit === null
    ? null
    : `${seats.used} of ${seats.limit} ${seats.limit === 1 ? "seat" : "seats"}`;

/**
 * The person's steps in the API's order, less the ones they dismissed. With
 * the CLI unpublished nobody can deploy yet, so the deploy step shows only
 * once it's done and the CLI step not at all.
 */
export function setupSteps(
  home: HomeData,
  billing: Billing | null | undefined,
  dismissed: readonly string[],
): SetupStep[] {
  const setup = home.setup!;
  const agent = setup.agent;
  const members = home.members;
  const credits = billing?.credits
    ? usd(creditsUsd(billing.credits.remaining - billing.credits.owed))
    : null;
  const invited = setup.invited > 0 || (members?.count ?? 1) > 1;
  const step = (key: SetupStepKey): SetupStep | null => {
    switch (key) {
      case "cli":
        return CLI_PUBLISHED
          ? {
              key,
              label: "Install and sign in",
              done: !!setup.cli,
              line: setup.cli,
              action: null,
              open: null,
              dismiss: null,
            }
          : null;
      case "deploy":
        return CLI_PUBLISHED || agent
          ? {
              key,
              label: "Deploy your first agent",
              done: !!agent,
              line: agent ? `${agent.slug} · Live` : null,
              action: null,
              open: agent
                ? { label: "Open", href: `/agents/${enc(agent.slug)}` }
                : null,
              dismiss: null,
            }
          : null;
      case "case":
        return {
          key,
          label: "See your first case",
          done: !!setup.firstCase,
          line: null,
          action: agent
            ? {
                label: "Start a case",
                href: `/agents/${enc(agent.slug)}/cases`,
              }
            : null,
          open:
            agent && setup.firstCase
              ? {
                  label: "Open",
                  href: `/agents/${enc(agent.slug)}/cases/${enc(setup.firstCase.id)}`,
                }
              : null,
          dismiss: null,
        };
      case "invite":
        return {
          key,
          label: "Invite your team",
          done: invited,
          line: invited
            ? setup.invited > 0
              ? `${setup.invited} invited`
              : null
            : members
              ? seatsLine(members.seats)
              : null,
          action: {
            label: "Invite people",
            href: "/settings/organization/members",
          },
          open: null,
          dismiss: "invite-team",
        };
      case "payment":
        return {
          key,
          label: "Add a payment method",
          done: !!billing?.card,
          line: billing?.card
            ? `Card ending in ${billing.card.last4}`
            : credits && `${credits} in credits`,
          action: {
            label: "Add card",
            href: "/settings/organization/billing",
          },
          open: null,
          dismiss: "add-payment-method",
        };
      case "group":
        return {
          key,
          label: "Create a group",
          done: !!setup.group,
          line: setup.group,
          action: {
            label: "Create group",
            href: "/settings/organization/groups",
          },
          open: null,
          dismiss: "create-group",
        };
      case "sso":
        return {
          key,
          label: "Set up SSO",
          done: !!setup.sso,
          line: setup.sso,
          action: { label: "Set up", href: "/settings/organization/sso" },
          open: null,
          dismiss: "set-up-sso",
        };
    }
  };
  return setup.steps
    .flatMap((key) => step(key) ?? [])
    .filter((s) => s.done || !s.dismiss || !dismissed.includes(s.dismiss));
}

const LINKS = {
  owner: [
    { icon: Rocket, label: "Quickstart", path: "quickstart" },
    { icon: Compass, label: "How it works", path: "how-it-works" },
    { icon: Code, label: "Coding agents and MCP", path: "mcp" },
    {
      icon: Plug,
      label: "MCP servers and secrets",
      path: "concepts/secrets-and-mcp",
    },
    {
      icon: Users,
      label: "Groups and access",
      path: "concepts/groups-and-access",
    },
    {
      icon: Shield,
      label: "Security and data handling",
      path: "deploy-and-operate/security-and-data-handling",
    },
  ],
  developer: [
    { icon: Rocket, label: "Quickstart", path: "quickstart" },
    { icon: FileText, label: "SDK", path: "sdk" },
    { icon: Terminal, label: "Deploy with the CLI", path: "cli/deploy" },
    { icon: Code, label: "Coding agents and MCP", path: "mcp" },
    {
      icon: Plug,
      label: "MCP servers and secrets",
      path: "concepts/secrets-and-mcp",
    },
    {
      icon: BookOpen,
      label: "Auto-deploy from GitHub",
      path: "deploy-and-operate/github-app",
    },
  ],
} as const satisfies Record<
  string,
  readonly { icon: IconComponent; label: string; path: string }[]
>;

// Docs that start by installing the unpublished packages.
const NEEDS_CLI: ReadonlySet<string> = new Set([
  "quickstart",
  "sdk",
  "cli/deploy",
  "deploy-and-operate/github-app",
]);

const promptFor = (origin: string, orgName: string, orgId: string) =>
  `# Deploy your first Preprocess agent

Set up Preprocess for ${orgName} (\`${orgId}\`), write an agent, deploy it and run a test case.

1. Install \`@preprocess/sdk\` and \`zod\`, plus \`@preprocess/cli\` as a dev dependency, in the current project (or initialize a new TypeScript project if the directory is empty): \`npm install @preprocess/sdk zod && npm install --save-dev @preprocess/cli\`.
2. Run \`npx preprocess login --api ${origin}\` and ask me to approve the code in my browser for organization \`${orgName}\` (\`${orgId}\`). Never write an API key or credential to a file.
3. Ask me in one question what work the agent should do. If I don't have a use case yet, build the invoice-coding agent from https://docs.preprocess.com/quickstart.
4. Write \`src/index.ts\` with a default export of \`agent({ instructions, model, tools, schema })\` from \`@preprocess/sdk\`. Declare any required secrets in \`secrets\` and read them from \`env\` inside \`run\`, set \`sideEffects: true\` on tools that change external systems, and set \`approval\` where a person must approve before a tool runs.
5. Run \`npx preprocess deploy\`, fix any warnings it prints and share the agent's link: \`${origin}/agents/<name>\`.
6. Start one test case with \`npx preprocess cases create --agent <name> --text "<sample input>"\` and share the case link so I can open it.`;

const today = () =>
  new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });

function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  return {
    copied,
    copy: () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      void navigator.clipboard.writeText(text);
    },
  };
}

export function SetupHome({
  home,
  firstName,
  dismissed,
  onDismiss,
  onFinish,
}: Readonly<{
  home: HomeData;
  firstName: string | null;
  dismissed: readonly string[];
  onDismiss: (card: SetupCard) => void;
  onFinish: () => void;
}>) {
  const organizationId = useOrganizationId();
  const orgName = useOrganizations().find((o) => o.id === organizationId)?.name;
  const owner = home.roles.owner;
  const manager = owner || home.roles.admin;
  const billing = useBilling();
  const { docsUrl } = rootRoute.useLoaderData({ select: (d) => d.helpLinks });
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const prompt = promptFor(
    origin,
    orgName ?? "my organization",
    organizationId,
  );
  const copier = useCopy(prompt);

  const steps = setupSteps(home, owner ? billing.data : null, dismissed);
  const done = steps.filter((s) => s.done).length;
  const total = steps.length;
  const current = steps.find((s) => !s.done) ?? null;
  const agent = home.setup!.agent;
  const live =
    current !== null &&
    done === 1 &&
    steps[0]?.key === "deploy" &&
    !!agent &&
    manager;
  const use = (step: SetupStep, position: number) => () =>
    captureProductEvent("home_card_clicked", {
      card: EVENT[step.key],
      position,
    });

  const copyPill = (
    <button
      className={cn(PILL, "home-hero-button pl-3")}
      onClick={copier.copy}
      style={medium}
      type="button"
    >
      {copier.copied ? (
        <Check className="size-4" strokeWidth={1.15} />
      ) : (
        <Copy className="size-4" strokeWidth={1.15} />
      )}
      {copier.copied ? "Copied" : "Copy prompt"}
    </button>
  );
  const pill = (link: Link, primary: boolean, onClick?: () => void) => (
    <AppLink
      className={cn(PILL, primary ? "home-hero-button" : "home-hero-ghost")}
      href={link.href}
      key={link.href + link.label}
      onClick={onClick}
      style={medium}
    >
      {link.label}
    </AppLink>
  );
  const openAgent = agent && {
    label: `Open ${agent.slug}`,
    href: `/agents/${enc(agent.slug)}`,
  };
  const invite = {
    label: "Invite a developer",
    href: "/settings/organization/members",
  };

  let caption: ReactNode = current
    ? `Step ${steps.indexOf(current) + 1} of ${total}`
    : `${total} of ${total} done`;
  let title = current?.label ?? `${orgName ?? "Your organization"} is set up`;
  let pills: ReactNode[] = [];
  if (!current)
    pills = [
      <button
        className={cn(PILL, "home-hero-button")}
        key="done"
        onClick={onFinish}
        style={medium}
        type="button"
      >
        Done
      </button>,
    ];
  else if (live) {
    caption = (
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="home-hero-live size-1.5 rounded-full"
        />
        {`Your first agent · 1 of ${total} done`}
      </span>
    );
    title = `${agent.slug} is live`;
    const firstCase = home.setup!.firstCase;
    pills = [
      ...(firstCase
        ? [
            pill(
              {
                label: "Open first case",
                href: `/agents/${enc(agent.slug)}/cases/${enc(firstCase.id)}`,
              },
              true,
            ),
          ]
        : []),
      pill(openAgent!, !firstCase),
    ];
  } else if (current.key === "deploy" || current.key === "cli") {
    pills = [
      <span key="copy">{copyPill}</span>,
      ...(manager ? [pill(invite, false)] : []),
    ];
  } else if (current.action) {
    const index = steps.indexOf(current);
    pills = [
      pill(current.action, true, use(current, index)),
      ...(current.key === "case" && openAgent ? [pill(openAgent, false)] : []),
    ];
  }

  return (
    <>
      <section
        aria-label="Setup"
        className="home-hero relative h-[400px] shrink-0 overflow-hidden sm:h-[300px]"
      >
        <div aria-hidden="true" className="pp-panel" />
        <SetupOrbit
          className="absolute top-0 right-0 hidden sm:block"
          done={done}
          live={live}
          size="desktop"
          total={total}
        />
        <SetupOrbit
          className="absolute top-0 right-0 sm:hidden"
          done={done}
          live={live}
          size="mobile"
          total={total}
        />
        <div className="relative z-[2] flex h-full flex-col p-6 sm:px-10 sm:py-9">
          <p className="home-hero-muted text-caption" suppressHydrationWarning>
            {today()}
          </p>
          <h1
            className="mt-1 text-title tracking-[-0.02em] sm:text-display sm:tracking-[-0.03em]"
            style={medium}
          >
            {`${done === 0 ? "Welcome" : "Welcome back"}${firstName ? `, ${firstName}` : ""}`}
          </h1>
          <div className="mt-auto flex flex-col items-start gap-1">
            <p className="home-hero-muted text-caption tabular-nums">
              {caption}
            </p>
            <p className="text-title" style={medium}>
              {title}
            </p>
            {pills.length ? (
              <div className="mt-3 flex flex-wrap gap-2">{pills}</div>
            ) : null}
          </div>
        </div>
      </section>

      <section
        aria-labelledby="home-setup"
        className="flex flex-col gap-3 lg:gap-4"
      >
        <h2 className="flex items-baseline gap-2" id="home-setup">
          <span className="text-title text-foreground" style={medium}>
            {manager
              ? orgName
                ? `Set up ${orgName}`
                : "Set up your organization"
              : "Get started"}
          </span>
          <span className="text-caption tabular-nums text-muted-foreground">
            {`${done} of ${total} done`}
          </span>
        </h2>
        <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-start lg:gap-4">
          <ol
            className={cn(
              SURFACE,
              "flex w-full min-w-0 flex-1 flex-col overflow-hidden px-[18px] py-1.5 sm:px-5",
            )}
          >
            {steps.map((step, i) => (
              <StepRow
                active={step === current}
                index={i}
                key={step.key}
                onDismiss={() => step.dismiss && onDismiss(step.dismiss)}
                onUse={use(step, i)}
                origin={origin}
                prompt={prompt}
                step={step}
              />
            ))}
          </ol>
          {docsUrl ? (
            <aside
              aria-labelledby="home-help"
              className={cn(
                SURFACE,
                "flex w-full min-w-0 flex-col overflow-hidden p-[18px] sm:p-5 lg:w-[344px] lg:shrink-0",
              )}
            >
              <div className="flex items-center justify-between">
                <h3
                  className="text-subtitle text-foreground"
                  id="home-help"
                  style={medium}
                >
                  Helpful for setup
                </h3>
                <a
                  className="flex items-center gap-1 rounded-full text-caption text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  href={docsUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Docs
                  <ArrowUpRight className="size-3" strokeWidth={1.15} />
                </a>
              </div>
              <ul className="mt-3 flex min-w-0 flex-col">
                {LINKS[manager ? "owner" : "developer"]
                  .filter((link) => CLI_PUBLISHED || !NEEDS_CLI.has(link.path))
                  .map((link) => (
                    <li
                      className="border-t border-border first:border-t-0"
                      key={link.path}
                    >
                      <a
                        className="flex h-12 min-w-0 items-center gap-3 rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        href={`${docsUrl}/${link.path}`}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        <span className="home-tint flex size-8 shrink-0 items-center justify-center rounded-[10px] text-foreground">
                          <link.icon className="size-4" strokeWidth={1.15} />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-body text-foreground">
                            {link.label}
                          </span>
                          <span className="truncate text-caption text-muted-foreground">
                            {`docs/${link.path.split("/").pop()}`}
                          </span>
                        </span>
                        <ArrowUpRight
                          className="size-3.5 shrink-0 text-muted-foreground"
                          strokeWidth={1.15}
                        />
                      </a>
                    </li>
                  ))}
              </ul>
            </aside>
          ) : null}
        </div>
      </section>
    </>
  );
}

function StepRow({
  step,
  index,
  active,
  prompt,
  origin,
  onUse,
  onDismiss,
}: Readonly<{
  step: SetupStep;
  index: number;
  active: boolean;
  prompt: string;
  origin: string;
  onUse: () => void;
  onDismiss: () => void;
}>) {
  const expands =
    CLI_PUBLISHED && active && (step.key === "deploy" || step.key === "cli");
  const [cli, setCli] = useState(false);
  const copier = useCopy(prompt);
  const lines = prompt.split("\n").filter(Boolean);
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col py-3",
        index > 0 && "border-t border-border",
      )}
    >
      <div className="flex min-h-8 items-center gap-3">
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full text-caption tabular-nums",
            step.done
              ? "bg-foreground text-background"
              : active
                ? "text-foreground shadow-[inset_0_0_0_1.5px_var(--foreground)]"
                : "text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]",
          )}
          style={active ? medium : undefined}
        >
          {step.done ? (
            <Check aria-label="Done" className="size-3.5" strokeWidth={1.5} />
          ) : (
            index + 1
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
          <span
            className={cn(
              "truncate text-body",
              step.done ? "text-muted-foreground" : "text-foreground",
            )}
            style={active ? medium : undefined}
          >
            {step.label}
          </span>
          {step.line ? (
            <span className="truncate text-caption text-muted-foreground">
              {step.line}
            </span>
          ) : null}
        </span>
        {step.done ? (
          step.open ? (
            <Button
              render={<AppLink href={step.open.href} />}
              size="compact"
              variant="ghost"
            >
              {step.open.label}
            </Button>
          ) : null
        ) : expands ? null : (
          <>
            {step.action ? (
              <Button
                onClick={onUse}
                render={<AppLink href={step.action.href} />}
                size="compact"
                variant={active ? "primary" : "secondary"}
              >
                {step.action.label}
              </Button>
            ) : null}
            {step.dismiss ? (
              <Button
                aria-label={`Skip ${step.label}`}
                className="-mr-1 text-muted-foreground"
                onClick={onDismiss}
                size="icon-compact"
                variant="ghost"
              >
                <X strokeWidth={1.15} />
              </Button>
            ) : null}
          </>
        )}
      </div>
      {expands ? (
        <div className="mt-3 flex min-w-0 flex-col gap-2 sm:pl-9">
          <div className="home-tint relative flex w-0 min-w-full flex-col rounded-[14px] py-2.5 pr-11 pl-3.5 font-mono text-[12px] leading-5">
            <span className="truncate text-foreground">{lines[0]}</span>
            <span className="truncate text-muted-foreground">{lines[1]}</span>
            <span className="truncate text-muted-foreground opacity-50">
              {lines[2]}
            </span>
            <Button
              aria-label={copier.copied ? "Copied" : "Copy prompt"}
              className="absolute top-1.5 right-1.5"
              onClick={copier.copy}
              size="icon-compact"
              variant="ghost"
            >
              {copier.copied ? (
                <Check strokeWidth={1.15} />
              ) : (
                <Copy strokeWidth={1.15} />
              )}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-expanded={cli}
              leadingIcon={Terminal}
              onClick={() => setCli((open) => !open)}
              size="compact"
              trailingIcon={ChevronDown}
              variant="ghost"
            >
              Use the CLI
            </Button>
          </div>
          {cli ? (
            <div className="flex flex-col gap-2">
              <CommandRow
                command={`npm install -g @preprocess/cli && preprocess login --api ${origin}`}
                onCopy={onUse}
                prompt
              />
              <CommandRow
                command="preprocess init my-agent && cd my-agent && npm install && preprocess deploy"
                onCopy={onUse}
                prompt
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
