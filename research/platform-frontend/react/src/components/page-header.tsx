// PageHeader and PageTitle from apps/app/src/components/page-header.tsx, in
// the variant without the sidebar trigger (the spike has no app sidebar).
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { SizeProvider } from "@preprocess/ui/lib/size-context";
import { cn } from "@preprocess/ui/lib/utils";
import type { ReactNode } from "react";

export function PageHeader({
  children,
  trailing,
  className,
}: Readonly<{
  children: ReactNode;
  trailing?: ReactNode;
  className?: string;
}>) {
  return (
    <header
      className={cn(
        "flex h-12 shrink-0 items-center gap-2 border-b border-border px-1.5",
        className,
      )}
    >
      <SizeProvider size="compact">
        <div className="flex min-w-0 flex-1 items-center gap-3 pl-1.5">
          {children}
        </div>
        {trailing ? (
          <div className="flex shrink-0 items-center gap-1 pr-1.5">
            {trailing}
          </div>
        ) : null}
      </SizeProvider>
    </header>
  );
}

export function PageTitle({
  children,
  id,
}: Readonly<{ children: ReactNode; id?: string }>) {
  return (
    <h1
      className="shrink-0 truncate text-body text-foreground"
      id={id}
      style={{ fontVariationSettings: fontWeights.semibold }}
    >
      {children}
    </h1>
  );
}
