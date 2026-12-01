// The organization's cases, live (docs/design/11-live-sync.md): every case
// the person may see, held in the tab and kept current by live sync. The
// case list, its counts and the case room's header read only from here, and
// filter, group and count in memory (list-org-cases.ts). Seeded scenarios
// hand their table in instead.

import { useQuery } from "@tanstack/react-query";
import type { ServerMessage, SyncCase } from "@preprocess/sync/protocol";
import { useMemo } from "react";

import {
  seedRows,
  useSyncConnection,
  useSyncStatus,
  type SyncStatus,
} from "../../lib/sync/connection";
import { useSyncedRows } from "../../lib/sync/synced-rows";
import { useOrganizationId } from "../auth/auth-context";
import { parseAgentId, parseCaseId } from "./agent-case-ref";
import { parseOrganizationId, type Case } from "./case";
import { appStatus, liveCaseDirectory } from "./case-api";
import { SEEDED_LIST_OPTIONS, type CaseListOptions } from "./list-org-cases";

export type CaseDirectory = Awaited<ReturnType<typeof liveCaseDirectory>>;

const NO_DIRECTORY: CaseDirectory = { groups: [], members: [] };

export type OrgCases = {
  readonly cases: readonly Case[];
  /** False until the first snapshot (and the people it names) arrived. */
  readonly ready: boolean;
  readonly status: SyncStatus;
  readonly options: CaseListOptions;
};

export function toCase(
  organizationId: string,
  row: SyncCase,
  directory: CaseDirectory,
): Case {
  const people = new Map(directory.members.map((m) => [m.userId, m]));
  const group = directory.groups.find((g) => g.id === row.waitingOnGroupId);
  return {
    id: parseCaseId(row.id),
    agentId: parseAgentId(row.agentSlug),
    orgId: parseOrganizationId(organizationId),
    title: row.title || null,
    status: appStatus(row.status),
    awaiting: group ? [group.name] : [],
    assignees: row.assigneeIds.map((id) => {
      const person = people.get(id);
      return {
        id,
        name: person?.name ?? "",
        email: person?.email ?? "",
        groups: person?.groups.map((g) => g.name) ?? [],
      };
    }),
    externalId: null,
    costCents: Math.round(row.costMicroUsd / 10_000),
    previewBranch:
      row.environment === "preview" ? (row.branch ?? "preview") : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Every case the person may see; `seeded` replaces live sync in dev states.
 * `directory` is the route's copy of the people and groups, or the read
 * the route deferred, and `seed` the route's first sync frames, so the page
 * renders with its rows. Until the tab holds the people and groups, rows show
 * without their names.
 */
export function useOrgCases(
  seeded: readonly Case[] | null,
  directory: CaseDirectory | Promise<CaseDirectory> | null,
  seed: readonly ServerMessage[] | null,
): OrgCases {
  const organizationId = useOrganizationId();
  const connection = useSyncConnection(seeded ? null : organizationId, seed);
  // The seed's rows, which the server renders and hydration reads.
  const caseSeed = useMemo(() => seedRows(seed, "case"), [seed]);
  const rows = useSyncedRows(connection?.cases ?? null, caseSeed);
  const { status, ready } = useSyncStatus(connection, "case");
  const key = ["case-directory", organizationId];
  const people = useQuery({
    queryKey: key,
    queryFn: () =>
      directory instanceof Promise ? directory : liveCaseDirectory(),
    initialData:
      directory instanceof Promise ? undefined : (directory ?? undefined),
    enabled: connection !== null,
    staleTime: Number.POSITIVE_INFINITY,
    meta: { notices: ["directory"] },
  });
  const groups = people.data?.groups;
  const cases = useMemo(
    () =>
      people.data || directory instanceof Promise
        ? rows.map((row) =>
            toCase(organizationId, row, people.data ?? NO_DIRECTORY),
          )
        : [],
    [rows, people.data, directory, organizationId],
  );
  const options = useMemo(
    () => ({ awaiting: groups?.map((g) => g.name) ?? [], assignment: [] }),
    [groups],
  );
  if (seeded)
    return {
      cases: seeded,
      ready: true,
      status: "live",
      options: SEEDED_LIST_OPTIONS,
    };
  return {
    cases,
    // The server has no connection: the seed is what it renders.
    ready: (connection ? ready : seed !== null) && people.data !== undefined,
    status,
    options,
  };
}
