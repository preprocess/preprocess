// Home, live (docs/design/11-live-sync.md, Home): the server's part
// (homeBaseQuery, refreshed by change notices) and the tab's synced cases,
// agents and inbox, from which the counts, previews and waiting items are
// worked out in memory. Rows change in place, so updates never reset the
// page. A visit with the tab's rows and the server's part held reads
// nothing.

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { useSyncedRows } from "../../lib/sync/collection";
import {
  seedHolds,
  seedRows,
  syncConnection,
  useSyncStatus,
} from "../../lib/sync/connection";
import { useOrganizationId } from "../auth/auth-context";
import { syncedItem, toItem } from "../inbox/inbox-items";
import {
  caseDirectoryQuery,
  homeBaseQuery,
  type HomeLoad,
  type LiveHomePage,
} from "./home-api";
import { homeFromRows } from "./home-rows";

// Today's windows move with the clock, not only with the rows.
function useNow(start: number) {
  const [now, setNow] = useState(start);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * Home's data, as HomePage takes it. Null until the tab or the seed has
 * cases, agents and inbox: a page rendered without a seed waits for the
 * socket.
 */
export function useLiveHome(page: LiveHomePage): HomeLoad | null {
  const organizationId = useOrganizationId();
  // The server's query client is shared by every request: the server
  // renders from the loader's data only, and never caches a person's Home.
  const browser = typeof window !== "undefined";
  const cached = useQuery({
    ...homeBaseQuery(organizationId),
    initialData: browser ? page.base : undefined,
    enabled: browser,
  }).data;
  const directory = useQuery({
    ...caseDirectoryQuery(organizationId),
    initialData: browser ? page.directory : undefined,
    enabled: browser,
  }).data;
  const base = (browser && cached) || page.base;
  const { groups } = (browser && directory) || page.directory;
  const { seed } = page;
  const connection = useMemo(
    () => syncConnection(organizationId, seed),
    [organizationId, seed],
  );
  // Each entity comes from the tab once it holds it, else from this page's
  // seed: the tab may hold only what another page's seed carried.
  const pick = <T extends { id: string }>(
    synced: readonly T[],
    held: boolean,
    seeded: readonly T[],
    entity: "case" | "agent" | "inbox",
  ) => (held ? synced : seedHolds(seed, entity) ? seeded : null);
  const seededCases = useMemo(() => seedRows(seed, "case"), [seed]);
  const seededAgents = useMemo(() => seedRows(seed, "agent"), [seed]);
  const seededInbox = useMemo(() => seedRows(seed, "inbox"), [seed]);
  const cases = pick(
    useSyncedRows(connection?.cases ?? null, seededCases),
    useSyncStatus(connection, "case").ready,
    seededCases,
    "case",
  );
  const agents = pick(
    useSyncedRows(connection?.agents ?? null, seededAgents),
    useSyncStatus(connection, "agent").ready,
    seededAgents,
    "agent",
  );
  const inbox = pick(
    useSyncedRows(connection?.inbox ?? null, seededInbox),
    useSyncStatus(connection, "inbox").ready,
    seededInbox,
    "inbox",
  );
  const now = useNow(page.now);
  const home = useMemo(
    () => cases && agents && homeFromRows(base, cases, agents, now),
    [base, cases, agents, now],
  );
  const waiting = useMemo(
    () =>
      inbox &&
      [...inbox]
        .sort((a, b) => a.at.localeCompare(b.at))
        .map((row) => toItem(syncedItem(row, groups))),
    [inbox, groups],
  );
  if (!home || !waiting) return null;
  return { home, waiting };
}
