// Home's loading state, apart from the page so the route can show it without
// pulling the whole Home page into the first-load chunk.

import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { Skeleton } from "@preprocess/ui/components/skeleton";
import { cn } from "@preprocess/ui/lib/utils";
import type { ReactNode } from "react";

import { HomeHero, pulseFor } from "./home-hero";

export const SURFACE =
  "rounded-[24px] bg-surface-5 p-[18px] shadow-[var(--shadow-2)] sm:p-5";

export const greetingFor = (isNew: boolean, firstName: string | null) =>
  `${isNew ? "Welcome" : "Welcome back"}${firstName ? `, ${firstName}` : ""}`;

export const PREVIEWS = "flex flex-col gap-3 lg:gap-4";
export const ROW = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:gap-4";

export function HomeFrame({ children }: Readonly<{ children: ReactNode }>) {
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

export function TileFrame({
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

export function TileLines({ lines }: Readonly<{ lines: readonly number[] }>) {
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
