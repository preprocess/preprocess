import { Button } from "@preprocess/ui/components/button";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import {
  ArrowRight,
  Braces,
  Check,
  ChevronDown,
  Code,
  Copy,
  Plug,
  Terminal,
} from "@preprocess/ui/lib/icons";
import { typeClass } from "@preprocess/ui/lib/type-scale";
import { cn } from "@preprocess/ui/lib/utils";
import type { ReactNode } from "react";

import { CopyPage } from "./copy-page";
import { PageLink } from "./page-tree";
import { useAgentPrompt } from "@/lib/use-agent-prompt";

const medium = { fontVariationSettings: fontWeights.medium };

// The home page's opening: an eyebrow, the headline and the lede. Where the
// right column is folded away, Copy page is an icon beside the eyebrow.
export function Hero({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <header>
      <div className="flex h-8 items-center justify-between">
        <p className={cn(typeClass("caption"), "text-muted-foreground")}>
          Overview
        </p>
        <div className="xl:hidden">
          <CopyPage icon />
        </div>
      </div>
      <h1
        className="mt-3 text-[28px] leading-[34px] tracking-[-0.03em] text-foreground sm:text-[40px] sm:leading-[48px] lg:mt-8"
        data-page-title
        style={medium}
      >
        {title}
      </h1>
      <div className="mt-3 text-[15px] leading-6 text-muted-foreground sm:mt-4 sm:text-[17px] sm:leading-7">
        {children}
      </div>
    </header>
  );
}

// The one highlighted run of text on the page, as www sets it.
export function Highlight({ children }: { children: ReactNode }) {
  return <span className="docs-highlight">{children}</span>;
}

const pearl = (alpha: number) => `rgb(251 247 240 / ${alpha})`;

const tiles = [
  { left: "20%", top: "30%" },
  { left: "80%", top: "40%" },
  { left: "72%", top: "80%" },
];

// An agent module wired to its tools.
function SdkArt() {
  return (
    <>
      <svg
        className="inset-0 size-full"
        preserveAspectRatio="none"
        viewBox="0 0 100 100"
      >
        {tiles.map(({ left, top }) => (
          <polyline
            fill="none"
            key={left}
            points={`50,52 ${parseFloat(left)},52 ${parseFloat(left)},${parseFloat(top)}`}
            stroke={pearl(0.28)}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      {tiles.map((position) => (
        <span
          className="home-glass home-tile"
          key={position.left}
          style={position}
        />
      ))}
      <span className="home-glass home-module">
        <span className="home-core" />
      </span>
    </>
  );
}

// The home page's list of ways in: the slate art, then the tools as rows.
export function ArtCards({ children }: { children: ReactNode }) {
  return (
    <>
      <div aria-hidden className="home-art mt-10 lg:mt-12">
        <SdkArt />
      </div>
      <section className="mt-14">
        <h2
          className={cn(typeClass("title"), "text-foreground")}
          id="start-building"
          style={medium}
        >
          Start building
        </h2>
        <div className="mt-2">{children}</div>
      </section>
    </>
  );
}

const rowIcons = { sdk: Code, cli: Terminal, mcp: Plug, api: Braces };

// A link to one of the four tools: an icon tile, its title, what it covers
// and an arrow, with a hairline between rows.
export function ArtCard({
  title,
  description,
  href,
  art,
}: {
  title: string;
  description: string;
  href: string;
  art: keyof typeof rowIcons;
  hint?: string;
}) {
  const Icon = rowIcons[art];
  return (
    <PageLink
      className="group flex items-center gap-4 py-4 shadow-[inset_0_-1px_0_var(--border)] last:shadow-none sm:py-5"
      url={href}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-foreground shadow-[inset_0_0_0_1px_var(--border)]">
        <Icon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(typeClass("subtitle"), "text-foreground")}
          style={medium}
        >
          {title}
        </span>
        <span className={cn(typeClass("body"), "text-muted-foreground")}>
          {description}
        </span>
      </span>
      <ArrowRight
        className="shrink-0 text-foreground transition-transform duration-150 group-hover:translate-x-0.5"
        size={16}
      />
    </PageLink>
  );
}

// A numbered path of steps, each with its code beside it.
export function Steps({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-14 sm:mt-22">
      <h2
        className={cn(typeClass("title"), "text-foreground")}
        id="deploy-your-first-agent"
        style={medium}
      >
        {title}
      </h2>
      <p className={cn(typeClass("body"), "mt-1 text-muted-foreground")}>
        {description}
      </p>
      <ol className="home-steps mt-7">{children}</ol>
    </section>
  );
}

export function Step({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <li className="home-step grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 sm:grid-cols-[28px_250px_minmax(0,1fr)] sm:gap-x-5">
      <span className="home-step-number" style={medium} />
      <div className="pt-0.5">
        <p
          className={cn(typeClass("subtitle"), "text-foreground")}
          style={medium}
        >
          {title}
        </p>
        <p className={cn(typeClass("caption"), "mt-1 text-muted-foreground")}>
          {description}
        </p>
      </div>
      <div className="col-start-2 mt-3.5 min-w-0 sm:col-start-3 sm:mt-0">
        {children}
      </div>
    </li>
  );
}

// The SDK prompt for a coding agent, offered whole with one button.
export function PromptBlock({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const prompt = useAgentPrompt("sdk");
  return (
    <section className="mt-14 rounded-3xl bg-surface-2 p-5 sm:mt-22 sm:p-7">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
        <div>
          <h2
            className={cn(typeClass("title"), "text-foreground")}
            style={medium}
          >
            {title}
          </h2>
          <p className={cn(typeClass("body"), "mt-1 text-muted-foreground")}>
            {description}
          </p>
        </div>
        <Button
          className="docs-app-step shrink-0"
          leadingIcon={prompt.copied ? Check : Copy}
          onClick={() => void prompt.copy()}
          variant="primary"
        >
          {prompt.copied ? "Copied" : "Copy prompt"}
        </Button>
      </div>
      <div className="mt-5 overflow-hidden rounded-2xl bg-surface-1 shadow-[inset_0_0_0_1px_var(--border)]">
        <div
          className={cn(
            typeClass("caption"),
            "docs-app-step flex h-10 items-center justify-between px-4 text-muted-foreground shadow-[inset_0_-1px_0_var(--border)]",
          )}
        >
          <span className="truncate">{prompt.title}</span>
          <span>Markdown</span>
        </div>
        <div className="relative">
          <pre
            className={cn(
              "overflow-hidden px-4 pt-3.5 font-mono text-[12px] leading-5 whitespace-pre-wrap text-foreground",
              prompt.expanded ? "pb-2" : "max-h-[190px]",
            )}
          >
            {prompt.text}
          </pre>
          {prompt.expanded ? null : (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-b from-transparent to-surface-1 to-60%" />
          )}
          <div
            className={cn(
              "flex justify-center",
              prompt.expanded ? "pb-4" : "absolute inset-x-0 bottom-3.5",
            )}
          >
            <Button
              className={cn(
                "docs-app-step",
                prompt.expanded && "[&_svg]:rotate-180",
              )}
              onClick={() => prompt.setExpanded(!prompt.expanded)}
              size="compact"
              trailingIcon={ChevronDown}
              variant="secondary"
            >
              {prompt.expanded ? "Collapse prompt" : "Expand prompt"}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
