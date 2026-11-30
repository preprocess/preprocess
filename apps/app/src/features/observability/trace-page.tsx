"use client";

import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import {
  ArrowLeft,
  Braces,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheckIcon,
  Copy,
  Play,
  Plug,
  ScanText,
  ShareUpRight,
  Users,
  WrenchScrewdriver,
} from "@preprocess/ui/lib/icons";
import { cn } from "@preprocess/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ComponentType, type ReactNode, useState } from "react";

import { GoneArt } from "../../components/empty-art";
import { parseAgentCaseRef } from "../agent-cases/agent-case-ref";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsError,
  SettingsSkeletonRows,
  SkeletonLine,
} from "../settings/kit";
import { SettingsPageHeader } from "../settings/settings-widgets";
import {
  formatCost,
  formatCount,
  shortId,
  formatDuration,
  formatStarted,
  type Step,
  type StepKind,
  type Trace,
  useTrace,
} from "./observability-api";
import { RunStatusBadge } from "./runs-view";

const KIND: Record<
  StepKind,
  { icon: ComponentType<{ size?: number; className?: string }>; label: string }
> = {
  run: { icon: Play, label: "Run" },
  ocr: { icon: ScanText, label: "OCR" },
  model: { icon: Brain, label: "Model call" },
  tool: { icon: WrenchScrewdriver, label: "Tool call" },
  mcp: { icon: Plug, label: "MCP call" },
  decide: { icon: Braces, label: "Decide" },
  approval: { icon: Users, label: "Approval" },
  answer: { icon: CircleCheckIcon, label: "Answer" },
  error: { icon: CircleAlert, label: "Error" },
};

// Names shown in body text; the rest are ids, in mono.
const PROSE: ReadonlySet<StepKind> = new Set([
  "run",
  "ocr",
  "approval",
  "answer",
  "error",
]);

const compactFormat = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const compact = {
  format: (n: number) => compactFormat.format(n).toLowerCase(),
};
const dateFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
});

const tokens = (input: number | null, output: number | null) =>
  formatCount(input ?? 0) + " in · " + formatCount(output ?? 0) + " out";

const offset = (ms: number) => "+" + formatDuration(ms);

/** Steps in tree order, each with its depth, without collapsed subtrees. */
function flatten(steps: Step[], collapsed: ReadonlySet<string>) {
  const children = new Map<string | null, Step[]>();
  for (const step of steps)
    children.set(step.parentId, [...(children.get(step.parentId) ?? []), step]);
  const rows: { step: Step; depth: number; parent: boolean }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const step of children.get(parentId) ?? []) {
      const parent = children.has(step.id);
      rows.push({ step, depth, parent });
      if (parent && !collapsed.has(step.id)) walk(step.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

// The step a trace opens on: a failure in a failed run, else the first tool
// call, else the first model call.
function defaultSpan(trace: Trace, steps: Step[]) {
  const failed =
    trace.run.status === "failed" &&
    steps.find((s) => s.status === "failed" && s.kind !== "run");
  return (
    failed ||
    steps.find((s) => s.kind === "tool") ||
    steps.find((s) => s.kind === "model") ||
    steps[0]
  )?.id;
}

function Waterfall({ step, total }: { step: Step; total: number }) {
  const left = Math.min((step.startMs / total) * 100, 99);
  const width = Math.max(
    ((step.durationMs ?? total - step.startMs) / total) * 100,
    1.2,
  );
  return (
    <div className="relative h-1.5 w-full rounded-full bg-muted">
      <div
        className={cn(
          "absolute inset-y-0 rounded-full",
          step.status === "failed" && step.kind !== "run"
            ? "bg-destructive"
            : step.status === "waiting"
              ? "bg-muted-foreground/40"
              : step.kind === "run"
                ? "bg-muted-foreground/50"
                : "bg-foreground/70",
        )}
        style={{ left: left + "%", width: Math.min(width, 100 - left) + "%" }}
      />
    </div>
  );
}

function StepRow({
  step,
  depth,
  parent,
  open,
  selected,
  total,
  onSelect,
  onToggle,
}: {
  step: Step;
  depth: number;
  parent: boolean;
  open: boolean;
  selected: boolean;
  total: number;
  onSelect: () => void;
  onToggle: () => void;
}) {
  // The run's own row stays neutral; its failure is the Error step below it.
  const failed = step.status === "failed" && step.kind !== "run";
  const Icon = failed ? CircleAlert : KIND[step.kind].icon;
  const caption =
    failed && step.error && step.error !== step.name
      ? step.error
      : step.retry
        ? "Retry " + step.retry
        : step.kind === "model" && step.tokensIn !== null
          ? tokens(step.tokensIn, step.tokensOut)
          : null;
  return (
    <div
      aria-selected={selected}
      className={cn(
        "grid min-h-11 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-1.5 outline-none md:grid-cols-[minmax(0,1fr)_120px_56px]",
        selected ? "bg-active" : "hover:bg-hover focus-visible:bg-hover",
      )}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      role="option"
      tabIndex={0}
    >
      <div
        className="flex min-w-0 items-center gap-2"
        style={{ paddingLeft: depth * 20 }}
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          {parent ? (
            <button
              aria-expanded={open}
              aria-label={KIND[step.kind].label}
              className="flex size-4 items-center justify-center rounded-sm hover:text-foreground"
              onClick={(event) => {
                event.stopPropagation();
                onToggle();
              }}
              type="button"
            >
              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          ) : null}
        </span>
        <Icon
          className={cn(
            "shrink-0",
            failed ? "text-destructive" : "text-muted-foreground",
          )}
          size={16}
        />
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 text-body text-foreground">
              {KIND[step.kind].label}
            </span>
            <span
              className={cn(
                "truncate text-muted-foreground",
                PROSE.has(step.kind) ? "text-body" : "font-mono text-caption",
              )}
            >
              {step.name}
            </span>
          </span>
          {caption ? (
            <span
              className={cn(
                "truncate text-caption",
                failed ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {caption}
            </span>
          ) : null}
        </span>
      </div>
      <div className="hidden md:block">
        <Waterfall step={step} total={total} />
      </div>
      <span className="text-right text-caption whitespace-nowrap text-muted-foreground tabular-nums">
        {step.durationMs === null ? "Waiting" : formatDuration(step.durationMs)}
      </span>
    </div>
  );
}

function Code({ children }: { children: string }) {
  return (
    <ScrollArea className="max-h-72 rounded-lg bg-muted" orientation="both">
      <pre
        className="px-3 py-2 font-mono text-caption break-words whitespace-pre-wrap text-foreground"
        style={{ fontVariationSettings: fontWeights.normal }}
      >
        {children}
      </pre>
    </ScrollArea>
  );
}

function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption">
      {rows.map(([k, value]) => (
        <div className="contents" key={k}>
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Detail({ step, steps }: { step: Step; steps: Step[] }) {
  const caller = steps.find((s) => s.id === step.parentId);
  const callerLabel =
    caller && caller.kind !== "run"
      ? KIND[caller.kind].label +
        " " +
        (steps.filter((s) => s.kind === caller.kind).indexOf(caller) + 1)
      : null;
  const model = step.kind === "model";
  const facts: [string, ReactNode][] = [
    ["Started", offset(step.startMs)],
    [
      "Duration",
      step.durationMs === null ? "Waiting" : formatDuration(step.durationMs),
    ],
    ...(callerLabel
      ? ([["Called by", callerLabel]] as [string, ReactNode][])
      : []),
    ...(step.tokensIn !== null
      ? ([["Tokens", tokens(step.tokensIn, step.tokensOut)]] as [
          string,
          ReactNode,
        ][])
      : []),
    ...(step.costMicroUsd !== null
      ? ([["Cost", formatCost(step.costMicroUsd)]] as [string, ReactNode][])
      : []),
    ...(step.stopReason
      ? ([["Stop", step.stopReason]] as [string, ReactNode][])
      : []),
    ...(step.retry
      ? ([["Retried", "Retry " + step.retry]] as [string, ReactNode][])
      : []),
    ...(step.server
      ? ([["Server", step.server]] as [string, ReactNode][])
      : []),
    [
      "Span",
      <code className="font-mono" key="span">
        {step.id}
      </code>,
    ],
  ];
  return (
    <SettingsCard className="flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-1">
        <span className="text-caption text-muted-foreground">
          {KIND[step.kind].label}
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "min-w-0 break-all text-body text-foreground",
              !PROSE.has(step.kind) && "font-mono",
            )}
            style={{ fontVariationSettings: fontWeights.medium }}
          >
            {step.name}
          </span>
          {step.status === "waiting" ? null : (
            <Badge
              className="shrink-0"
              color={step.status === "failed" ? "red" : "green"}
              variant="dot"
            >
              {step.status === "failed" ? "Failed" : "Passed"}
            </Badge>
          )}
        </span>
      </div>
      <Facts rows={facts} />
      {step.status === "failed" && step.error ? (
        <div className="flex flex-col gap-1 rounded-lg bg-destructive/8 px-3 py-2">
          <span className="text-body break-words text-destructive">
            {step.error}
          </span>
        </div>
      ) : null}
      {step.input ? (
        <>
          <span className="text-caption text-muted-foreground">
            {model ? "Last message in" : "Input"}
          </span>
          <Code>{step.input}</Code>
        </>
      ) : null}
      {step.output ? (
        <>
          <span className="text-caption text-muted-foreground">
            {model ? "Response" : "Output"}
          </span>
          <Code>{step.output}</Code>
        </>
      ) : null}
    </SettingsCard>
  );
}

function Summary({ trace, steps }: { trace: Trace; steps: Step[] }) {
  const sum = (pick: (s: Step) => number | null) =>
    steps.reduce((total, s) => total + (pick(s) ?? 0), 0);
  const cells: [string, string][] = [
    ["Started", formatStarted(trace.run.startedAt)],
    ["Duration", formatDuration(trace.run.durationMs)],
    [
      "Model calls",
      formatCount(steps.filter((s) => s.kind === "model").length),
    ],
    [
      "Tool calls",
      formatCount(
        steps.filter((s) => s.kind === "tool" || s.kind === "mcp").length,
      ),
    ],
    [
      "Tokens",
      compact.format(sum((s) => (s.kind === "model" ? s.tokensIn : null))) +
        " · " +
        compact.format(sum((s) => (s.kind === "model" ? s.tokensOut : null))),
    ],
    ["Cost", formatCost(trace.run.costMicroUsd)],
  ];
  return (
    <SettingsCard className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6">
      {cells.map(([label, value]) => (
        <div className="flex flex-col gap-0.5 px-5 py-3" key={label}>
          <span className="text-caption text-muted-foreground">{label}</span>
          <span className="text-body text-foreground tabular-nums">
            {value}
          </span>
        </div>
      ))}
    </SettingsCard>
  );
}

function TraceSkeleton() {
  return (
    <>
      <SettingsCard className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div className="flex flex-col gap-2 px-5 py-3" key={i}>
            <SkeletonLine role="caption" width={56} />
            <SkeletonLine width={72} />
          </div>
        ))}
      </SettingsCard>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <SettingsCard>
          <SettingsSkeletonRows count={8} />
        </SettingsCard>
        <div className="flex flex-col">
          <SettingsCard>
            <SettingsSkeletonRows count={5} />
          </SettingsCard>
        </div>
      </div>
    </>
  );
}

function Steps({
  trace,
  steps,
  span,
  onSpan,
}: {
  trace: Trace;
  steps: Step[];
  span: string | undefined;
  onSpan: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const total = Math.max(
    1,
    trace.run.durationMs,
    ...steps.map((s) => s.startMs + (s.durationMs ?? 0)),
  );
  const selected =
    steps.find((s) => s.id === span) ??
    steps.find((s) => s.id === defaultSpan(trace, steps));
  const rows = flatten(steps, collapsed);
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <SettingsCard className="flex flex-col py-1">
        <div className="hidden grid-cols-[minmax(0,1fr)_120px_56px] gap-3 px-4 pt-2 pb-1 text-caption text-muted-foreground md:grid">
          <span>Step</span>
          <span className="flex justify-between gap-1 whitespace-nowrap tabular-nums">
            <span>{formatDuration(0).replace("0.0", "0")}</span>
            <span>{formatDuration(total / 2)}</span>
            <span>{formatDuration(total)}</span>
          </span>
          <span className="text-right">Time</span>
        </div>
        <div aria-label="Steps" role="listbox">
          {rows.map(({ step, depth, parent }) => (
            <StepRow
              depth={depth}
              key={step.id}
              onSelect={() => onSpan(step.id)}
              onToggle={() =>
                setCollapsed((current) => {
                  const next = new Set(current);
                  if (!next.delete(step.id)) next.add(step.id);
                  return next;
                })
              }
              open={!collapsed.has(step.id)}
              parent={parent}
              selected={step.id === selected?.id}
              step={step}
              total={total}
            />
          ))}
        </div>
      </SettingsCard>
      <div className="flex flex-col">
        {selected ? <Detail step={selected} steps={steps} /> : null}
      </div>
    </div>
  );
}

/**
 * A run's trace (PRE-186): the case title over the run's status and ids,
 * the summary, the steps as a nested waterfall and the selected step's
 * detail. `agent` is the agent whose Observability tab opened it.
 */
export function TracePage({
  runId,
  span,
  agent,
}: {
  runId: string;
  span: string | undefined;
  agent: string | undefined;
}) {
  const navigate = useNavigate();
  const trace = useTrace(runId);
  const data = trace.data;
  const back = agent ? (
    <Link
      className="flex w-fit items-center gap-1 text-caption text-muted-foreground transition-colors hover:text-foreground"
      params={{ agentId: agent }}
      to="/agents/$agentId/observability"
    >
      <ArrowLeft aria-hidden="true" className="size-3.5" />
      {agent} · Observability
    </Link>
  ) : (
    <Link
      className="flex w-fit items-center gap-1 text-caption text-muted-foreground transition-colors hover:text-foreground"
      to="/settings/organization/observability"
    >
      <ArrowLeft aria-hidden="true" className="size-3.5" />
      Observability
    </Link>
  );
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        {back}
        {data ? (
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <SettingsPageHeader
              detail={
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
                  <RunStatusBadge status={data.run.status} />
                  <span className="min-w-0 break-all">
                    {data.run.agentSlug} · {shortId(data.run.deploymentId)} ·
                    Run {data.run.number} of {data.run.runs} ·{" "}
                    <span title={data.run.traceId}>
                      {data.run.traceId.slice(0, 8)}
                    </span>
                  </span>
                </span>
              }
              title={data.run.caseTitle ?? data.run.caseId}
            />
            <div className="flex shrink-0 gap-2">
              <Button
                leadingIcon={Copy}
                onClick={() =>
                  void navigator.clipboard.writeText(data.run.traceId)
                }
                size="compact"
                variant="ghost"
              >
                Copy trace ID
              </Button>
              <Button
                asChild
                leadingIcon={ShareUpRight}
                size="compact"
                variant="secondary"
              >
                <Link
                  params={parseAgentCaseRef({
                    agentId: data.run.agentSlug,
                    caseId: data.run.caseId,
                  })}
                  to="/agents/$agentId/cases/$caseId"
                >
                  Open case
                </Link>
              </Button>
            </div>
          </div>
        ) : trace.isError ? null : (
          <div className="flex flex-col gap-2">
            <SkeletonLine role="subtitle" width={280} />
            <SkeletonLine role="caption" width={360} />
          </div>
        )}
      </div>
      {trace.isError ? (
        <SettingsError error={trace.error} />
      ) : !data ? (
        <TraceSkeleton />
      ) : data.steps === null ? (
        <SettingsEmpty
          action={
            <Button asChild size="sm" variant="secondary">
              <Link to="/settings/organization/retention">See retention</Link>
            </Button>
          }
          art={<GoneArt />}
          description={
            "Deleted by retention on " +
            dateFormat.format(new Date(data.purgedAt ?? data.run.startedAt)) +
            "."
          }
          title="Trace deleted"
        />
      ) : (
        <>
          <Summary steps={data.steps} trace={data} />
          <Steps
            onSpan={(id) =>
              void navigate({
                to: ".",
                search: (prev: Record<string, unknown>) => ({
                  ...prev,
                  span: id,
                }),
                replace: true,
                resetScroll: false,
              })
            }
            span={span}
            steps={data.steps}
            trace={data}
          />
        </>
      )}
    </div>
  );
}
