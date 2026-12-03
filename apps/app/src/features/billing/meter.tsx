// A labeled usage bar, as Billing and Policies › Guardrails show spend
// against a limit. Without a ratio there is nothing to measure against, so
// no bar.

import type { ReactNode } from "react";

export function Bar({ value }: { value: number }) {
  return (
    <div
      aria-hidden="true"
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={
          value >= 1
            ? "h-full rounded-full bg-destructive"
            : "h-full rounded-full bg-foreground"
        }
        style={{ width: `${Math.min(100, Math.max(0, value) * 100)}%` }}
      />
    </div>
  );
}

export function Meter({
  label,
  value,
  ratio,
  hint,
}: {
  label: ReactNode;
  value?: ReactNode;
  ratio?: number;
  hint?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-body text-foreground">{label}</span>
        {value ? (
          <span className="text-body tabular-nums text-foreground">
            {value}
          </span>
        ) : null}
      </div>
      {ratio === undefined ? null : <Bar value={ratio} />}
      {hint ? (
        <span className="text-caption text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}
