// The organization's cases, live (docs/design/11-live-sync.md): every case
// the person may see, held in the tab and kept current by live sync. The
// case list, its counts and the case room's header read only from here, and
// filter, group and count in memory (list-org-cases.ts). Seeded scenarios
// hand their table in instead.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SyncCase } from "@preprocess/sync/protocol";
import { useEffect, useMemo } from "react";

import {
  syncConnection,
  useSyncStatus,
  type SyncStatus,
} from "../../lib/sync/connection";
import { useSyncedRows } from "../../lib/sync/collection";
import { useOrganizationId } from "../auth/auth-context";
import { parseAgentId, parseCaseId } from "./agent-case-ref";
import { parseOrganizationId, type Case } from "./case";
import { appStatus, liveCaseDirectory } from "./case-api";
import { SEEDED_LIST_OPTIONS, type CaseListOptions } from "./list-org-cases";

type Directory = Awaited<ReturnType<typeof liveCaseDirectory>>;

export type OrgCases = {
  readonly cases: readonly Case[];
  /** False until the first snapshot (and the people it names) arrived. */
  readonly ready: boolean;
  readonly status: SyncStatus;
  readonly options: CaseListOptions;
};

function toCase(
  organizationId: string,
  row: SyncCase,
  directory: Directory,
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

/** Every case the person may see; `seeded` replaces live sync in dev states. */
export function useOrgCases(seeded: readonly Case[] | null): OrgCases {
  const organizationId = useOrganizationId();
  const connection = useMemo(
    () => (seeded ? null : syncConnection(organizationId)),
    [seeded, organizationId],
  );
  const rows = useSyncedRows(connection?.cases ?? null);
  const { status, ready } = useSyncStatus(connection);
  const queryClient = useQueryClient();
  const key = ["case-directory", organizationId];
  const directory = useQuery({
    queryKey: key,
    queryFn: () => liveCaseDirectory(),
    enabled: connection !== null,
    staleTime: Number.POSITIVE_INFINITY,
  });
  useEffect(
    () =>
      connection?.onDirectoryChange(
        () => void queryClient.invalidateQueries({ queryKey: key }),
      ),
    [connection, queryClient, organizationId],
  );
  const groups = directory.data?.groups;
  const cases = useMemo(
    () =>
      directory.data
        ? rows.map((row) => toCase(organizationId, row, directory.data))
        : [],
    [rows, directory.data, organizationId],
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
    ready: ready && directory.data !== undefined,
    status,
    options,
  };
}
