import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { ArrowRight } from "@preprocess/ui/lib/icons";
import { cn } from "@preprocess/ui/lib/utils";

import "../../components/auth-panel.css";
import "./home-hero.css";
import type { HomeData } from "./home-api";
import { AppLink } from "./home-link";
import { OrbitArt, type OrbitVariant } from "./home-orbit";

// The Home hero (PRE-180): date, greeting and today's pulse in front of the
// orbit art. Every count is a link. An org with no deployed agent gets the
// first step instead of the pulse.

const medium = { fontVariationSettings: fontWeights.medium };

type Pulse = {
  readonly key: "running" | "done" | "waiting" | "failed" | "deploys";
  readonly label: string;
  readonly href: string;
};

const PULSE = {
  running: {
    key: "running",
    label: "Running now",
    href: "/cases?status=running",
  },
  done: { key: "done", label: "Done today", href: "/cases?status=completed" },
  waiting: { key: "waiting", label: "Waiting on you", href: "/inbox" },
  failed: {
    key: "failed",
    label: "Failed today",
    href: "/cases?status=failed",
  },
  deploys: { key: "deploys", label: "Deploys today", href: "/agents" },
} as const satisfies Record<Pulse["key"], Pulse>;

/** Up to three counts, by what the person does (spec: Hero). */
export function pulseFor(roles: HomeData["roles"]): readonly Pulse[] {
  const runs = roles.operator || roles.owner || roles.admin;
  if (roles.developer && runs)
    return [PULSE.running, PULSE.waiting, PULSE.failed];
  if (roles.developer) return [PULSE.running, PULSE.failed, PULSE.deploys];
  if (runs) return [PULSE.running, PULSE.done, PULSE.waiting];
  return [PULSE.running, PULSE.done];
}

const today = () =>
  new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });

export function HomeHero({
  greeting,
  pulse,
  counts,
  zero,
}: Readonly<{
  greeting: string;
  pulse: readonly Pulse[];
  /** Null while loading. */
  counts: Record<Pulse["key"], number> | null;
  zero: boolean;
}>) {
  const variant: OrbitVariant = !counts ? "loading" : zero ? "zero" : "live";
  const art = {
    variant,
    running: counts?.running ?? 0,
    done: counts?.done ?? 0,
  };
  return (
    <section
      aria-label="Today"
      className="home-hero relative h-[400px] shrink-0 overflow-hidden sm:h-[300px]"
    >
      <div aria-hidden="true" className="pp-panel" />
      <OrbitArt
        {...art}
        className="absolute top-0 right-0 hidden sm:block"
        size="desktop"
      />
      <OrbitArt
        {...art}
        className="absolute top-0 right-0 sm:hidden"
        size="mobile"
      />
      <div className="relative z-[2] flex h-full flex-col p-6 sm:px-10 sm:py-9">
        <p className="home-hero-muted text-caption" suppressHydrationWarning>
          {today()}
        </p>
        <h1
          className="mt-1 text-title tracking-[-0.02em] sm:text-display sm:tracking-[-0.03em]"
          style={medium}
        >
          {greeting}
        </h1>
        <div className="mt-auto">
          {zero && counts ? (
            <div className="flex flex-col items-start gap-4">
              <p className="text-title" style={medium}>
                Deploy your first agent
              </p>
              <AppLink
                className="home-hero-button inline-flex h-9 items-center rounded-full px-4 text-body outline-none focus-visible:ring-2 focus-visible:ring-[#fbf7f0]/60"
                href="/agents"
                style={medium}
              >
                Open agents
              </AppLink>
            </div>
          ) : (
            <ul className="flex flex-col sm:flex-row">
              {pulse.map((item, i) => (
                <li
                  className={cn(
                    "home-hero-divider sm:px-8",
                    i === 0 ? "sm:pl-0" : "sm:border-l",
                  )}
                  key={item.key}
                >
                  {counts ? (
                    <AppLink
                      className="flex min-h-11 items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[#fbf7f0]/60 sm:flex-col sm:items-start sm:gap-1"
                      href={item.href}
                    >
                      <span
                        className="w-11 text-title tabular-nums sm:w-auto sm:text-display"
                        style={medium}
                      >
                        {counts[item.key].toLocaleString("en-US")}
                      </span>
                      <span className="home-hero-muted flex flex-1 items-center gap-1.5 text-caption">
                        {item.key === "running" ? (
                          <span
                            aria-hidden="true"
                            className="home-hero-live size-1.5 rounded-full"
                          />
                        ) : null}
                        {item.label}
                        <ArrowRight
                          aria-hidden="true"
                          className="size-3"
                          strokeWidth={1.15}
                        />
                      </span>
                    </AppLink>
                  ) : (
                    <div className="flex min-h-11 items-center gap-3 sm:flex-col sm:items-start sm:gap-2">
                      <span className="home-hero-bar h-5 w-9 sm:h-8 sm:w-14" />
                      <span className="home-hero-bar h-3 w-24 sm:w-[84px]" />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
