// Change notices (docs/design/11-live-sync.md, Change notices): the org sync
// socket says when data that isn't synced row by row changed, and what shows
// it refetches in the background. Data on screen stays while it does, so
// scroll, selection, view and filters are untouched.
//
// Subscribe by kind, where an agent area such as `agents` covers
// `agents:<id>`, and `settings`
// every `settings:<area>`:
// - a query: `meta: { notices: ["settings:secrets"] }` on useQuery;
// - a route loader: `staticData: { notices: (match) => [...] }`;
// - anything else: `useSyncNotice(kinds, onChange)`.

import { noticeMatches } from "@preprocess/sync/client";
import type { AgentArea, ChangeKind } from "@preprocess/sync/protocol";
import type { QueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { onDataChanged } from "../data-changed";
import {
  openSyncConnection,
  syncConnection,
  type SyncConnection,
} from "./connection";

/** A kind, or a prefix of kinds such as `agents` or `settings`. */
export type NoticeKind = ChangeKind | AgentArea | "settings";

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: { notices?: readonly NoticeKind[] };
  }
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** The notices that make the route's loader run again. */
    notices?: (match: {
      params: Record<string, string>;
      loaderData?: unknown;
    }) => readonly NoticeKind[];
  }
}

const hears = (
  subscribed: readonly NoticeKind[] | undefined,
  kinds: readonly ChangeKind[] | null,
) =>
  Boolean(subscribed?.length) &&
  (kinds === null ||
    subscribed!.some((s) => kinds.some((kind) => noticeMatches(s, kind))));

/**
 * Opens the organization's connection once the browser is idle after
 * hydration, then runs `subscribe` with it, so opening the socket never
 * delays a page's first paint or first interaction.
 */
function whenIdle(
  organizationId: string,
  subscribe: (connection: SyncConnection) => (() => void) | undefined,
) {
  let unsubscribe: (() => void) | undefined;
  let cancelled = false;
  const run = () => {
    void syncConnection(organizationId).then((connection) => {
      if (!cancelled && connection) unsubscribe = subscribe(connection);
    });
  };
  const handle =
    typeof requestIdleCallback === "function"
      ? requestIdleCallback(run, { timeout: 2000 })
      : setTimeout(run, 1);
  return () => {
    cancelled = true;
    if (typeof requestIdleCallback === "function")
      cancelIdleCallback(handle as number);
    else clearTimeout(handle as ReturnType<typeof setTimeout>);
    unsubscribe?.();
  };
}

/**
 * The organization's sync connection for what every page shows (the
 * sidebar, a page header): the one already open, or the one the root opens
 * once the browser is idle. Null on the server and until then.
 */
export function useIdleSyncConnection(
  organizationId: string | null,
): SyncConnection | null {
  const [connection, setConnection] = useState(() =>
    organizationId ? openSyncConnection(organizationId) : null,
  );
  useEffect(() => {
    if (!organizationId) return;
    return whenIdle(organizationId, (opened) => {
      setConnection(opened);
      return undefined;
    });
  }, [organizationId]);
  return connection;
}

/**
 * Calls `onChange` when a notice of one of `kinds` arrives, or this tab's
 * own write changes one.
 */
export function useSyncNotice(
  organizationId: string,
  kinds: readonly NoticeKind[],
  onChange: () => void,
) {
  const latest = useRef({ kinds, onChange });
  latest.current = { kinds, onChange };
  useEffect(() => {
    const heard = (changed: readonly ChangeKind[] | null) => {
      if (hears(latest.current.kinds, changed)) latest.current.onChange();
    };
    const local = onDataChanged(({ kinds }) => heard(kinds));
    const remote = whenIdle(organizationId, (connection) =>
      connection.onNotice(heard),
    );
    return () => {
      local();
      remote();
    };
  }, [organizationId]);
}

/**
 * The root's integration: opens the organization's sync socket and, on each
 * notice, and on each write this tab makes (lib/data-changed.ts), refetches
 * the active queries and route loaders that subscribe to what changed.
 * Inactive queries are only marked stale.
 */
export function useSyncNotices(
  organizationId: string | null,
  queryClient: QueryClient,
) {
  const router = useRouter();
  useEffect(() => {
    if (!organizationId) return;
    type Match = (typeof router.state.matches)[number];
    // `fresh`: already refetched or refetching since the change, so left be.
    const refresh = (
      kinds: readonly ChangeKind[] | null,
      fresh: (key: unknown, loading: boolean, updatedAt: number) => boolean,
    ) => {
      void queryClient.invalidateQueries({
        predicate: (query) =>
          hears(query.meta?.notices, kinds) &&
          !fresh(
            query,
            query.state.fetchStatus === "fetching",
            query.state.dataUpdatedAt,
          ),
      });
      const heard = (match: Match) =>
        hears(
          router.routesById[match.routeId]?.options.staticData?.notices?.(
            match,
          ),
          kinds,
        ) && !fresh(match.id, Boolean(match.isFetching), match.updatedAt);
      // invalidate() also reloads stale matches, so only when one hears.
      if (router.state.matches.some(heard))
        void router.invalidate({ filter: heard });
    };
    // A write's own refresh waits for the code after it (a panel refetching
    // its list, or setting it from the answer) and leaves what that did.
    // What was already loading when the answer came may predate the write.
    const local = onDataChanged(({ kinds, at }) => {
      const loading = new Set<unknown>([
        ...queryClient.getQueryCache().findAll({ fetchStatus: "fetching" }),
        ...router.state.matches.flatMap((m) => (m.isFetching ? [m.id] : [])),
      ]);
      setTimeout(() =>
        refresh(
          kinds,
          (key, busy, updatedAt) =>
            !loading.has(key) && (busy || updatedAt >= at),
        ),
      );
    });
    const remote = whenIdle(organizationId, (connection) =>
      connection.onNotice((kinds) => refresh(kinds, () => false)),
    );
    return () => {
      local();
      remote();
    };
  }, [organizationId, queryClient, router]);
}
