// The person's inbox, live (docs/design/11-live-sync.md): items arrive as
// synced rows of their own (only theirs, of agents they may see), and the
// list and the cases it links to read only from here. Read marks are
// optimistic (inbox-reads.ts).

import { useQuery } from "@tanstack/react-query";
import type { ServerMessage, SyncInboxItem } from "@preprocess/sync/protocol";
import { useMemo } from "react";

import { useSyncedRows } from "../../lib/sync/collection";
import { seedRows, syncConnection } from "../../lib/sync/connection";
import { liveCaseDirectory } from "../agent-cases/case-api";
import { toCase, type CaseDirectory } from "../agent-cases/live-cases";
import { useOrganizationId } from "../auth/auth-context";
import { inboxCaseKey, type InboxCases } from "./inbox";
import { toItem, type ApiInboxItem } from "./inbox-items";
import { useMarking, useSettledMarks } from "./inbox-reads";
import type { InboxItem } from "./notification";

/** A synced item as the inbox API returns it, with its group's name. */
function apiItem(row: SyncInboxItem, directory: CaseDirectory): ApiInboxItem {
  const group = directory.groups.find((g) => g.id === row.groupId) ?? null;
  return {
    key: row.id,
    kind: row.kind,
    at: row.at,
    read: row.read,
    case: row.case && {
      id: row.case.id,
      agent: { id: row.case.agentId, slug: row.case.agentSlug },
      title: row.case.title,
      status: row.case.status,
    },
    group,
    message: row.message,
    approval: row.approval,
    guardrail: row.guardrail && {
      id: row.guardrail.id,
      agent:
        row.guardrail.agentId && row.guardrail.agentSlug
          ? { id: row.guardrail.agentId, slug: row.guardrail.agentSlug }
          : null,
      change: row.guardrail.change as NonNullable<
        ApiInboxItem["guardrail"]
      >["change"],
      reason: row.guardrail.reason,
      requestedBy: row.guardrail.requestedBy,
    },
    review: row.review && { fields: [...row.review.fields] },
  };
}

export type LiveInbox = {
  readonly items: readonly InboxItem[];
  /** The cases items link to, from the tab's synced cases. */
  readonly cases: InboxCases;
};

/**
 * The person's inbox, newest first. `seed` is the route's first sync frames
 * and `directory` its copy of the groups that items name, so the page
 * renders with its items.
 */
export function useLiveInbox(
  seed: readonly ServerMessage[] | null,
  directory: CaseDirectory | null,
): LiveInbox {
  const organizationId = useOrganizationId();
  const connection = useMemo(
    () => syncConnection(organizationId, seed),
    [organizationId, seed],
  );
  const inboxSeed = useMemo(() => seedRows(seed, "inbox"), [seed]);
  const caseSeed = useMemo(() => seedRows(seed, "case"), [seed]);
  const rows = useSyncedRows(connection?.inbox ?? null, inboxSeed);
  const caseRows = useSyncedRows(connection?.cases ?? null, caseSeed);
  const pending = useMarking(organizationId);
  useSettledMarks(organizationId, rows, pending);
  const people = useQuery({
    queryKey: ["case-directory", organizationId],
    queryFn: () => liveCaseDirectory(),
    initialData: directory ?? undefined,
    enabled: connection !== null,
    staleTime: Number.POSITIVE_INFINITY,
    meta: { notices: ["directory"] },
  });
  const names = people.data;
  const items = useMemo(
    () =>
      names
        ? [...rows]
            .sort((a, b) => b.at.localeCompare(a.at))
            .map((row) =>
              toItem(
                apiItem(
                  pending.has(row.id) ? { ...row, read: true } : row,
                  names,
                ),
              ),
            )
        : [],
    [rows, names, pending],
  );
  const cases = useMemo(() => {
    if (!names) return {};
    const linked = new Set(
      rows.flatMap((row) => (row.case ? [row.case.id] : [])),
    );
    const out: Record<string, ReturnType<typeof toCase>> = {};
    for (const row of caseRows)
      if (linked.has(row.id))
        out[inboxCaseKey(row.agentSlug, row.id)] = toCase(
          organizationId,
          row,
          names,
        );
    return out;
  }, [rows, caseRows, names, organizationId]);
  return { items, cases };
}
