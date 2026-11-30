// The person's inbox, live (docs/design/11-live-sync.md): items arrive as
// synced rows of their own (only theirs, of agents they may see), and the
// list and the cases it links to read only from here. Read marks are
// optimistic (inbox-reads.ts).

import { useQuery } from "@tanstack/react-query";
import type { ServerMessage } from "@preprocess/sync/protocol";
import { useMemo } from "react";

import { useSyncedRows } from "../../lib/sync/collection";
import { seedRows, syncConnection } from "../../lib/sync/connection";
import { liveCaseDirectory } from "../agent-cases/case-api";
import { toCase, type CaseDirectory } from "../agent-cases/live-cases";
import { useOrganizationId } from "../auth/auth-context";
import { inboxCaseKey, type InboxCases } from "./inbox";
import { syncedItem, toItem } from "./inbox-items";
import { useMarking, useSettledMarks } from "./inbox-reads";
import type { InboxItem } from "./notification";

type LiveInbox = {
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
                syncedItem(
                  pending.has(row.id) ? { ...row, read: true } : row,
                  names.groups,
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
