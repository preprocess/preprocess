import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ServerMessage } from "@preprocess/sync/protocol";

import type { Case } from "../features/agent-cases/case";
import { liveInboxPage, liveSyncSeed } from "../features/agent-cases/case-api";
import { loadCaseDirectory } from "../features/agent-cases/case-directory";
import type { CaseDirectory } from "../features/agent-cases/live-cases";
import { useOrganizationId } from "../features/auth/auth-context";
import { Inbox, inboxCaseKey, type InboxCases } from "../features/inbox/inbox";
import type { InboxScenario } from "../features/inbox/inbox-seed";
import { markLiveInboxRead } from "../features/inbox/inbox-reads";
import { useLiveInbox } from "../features/inbox/live-inbox";
import { loadInboxPage, markInboxRead } from "../features/inbox/load-inbox";
import {
  parseInboxSearch,
  type InboxItem,
  type InboxSearch,
} from "../features/inbox/notification";
import { pageFolds } from "../lib/page-folds";
import { syncReady } from "../lib/sync/connection";
import { currentScenario } from "../scenarios/current-scenario";

export const Route = createFileRoute("/inbox")({
  // Live, the items are synced rows: revisiting reuses the loader's groups,
  // which reload when the directory changes.
  staticData: { ownsHeader: true, notices: () => ["directory"] },
  staleTime: Number.POSITIVE_INFINITY,
  validateSearch: (search: Record<string, unknown>): InboxSearch =>
    parseInboxSearch(search),
  loader: async () => {
    const scenario = currentScenario().inbox;
    if (scenario === "live") {
      // The first sync frames, unless this tab already holds current rows,
      // and the directory, in one API call when the page folds are on.
      if (await pageFolds()) {
        const page = await liveInboxPage({
          data: syncReady() ? [] : ["inbox"],
        });
        return {
          live: true as const,
          seed: page.frames,
          directory: page.directory,
        };
      }
      const [seed, directory] = await Promise.all([
        syncReady() ? null : liveSyncSeed({ data: ["inbox"] }),
        loadCaseDirectory(),
      ]);
      return { live: true as const, seed, directory };
    }
    const page = await loadInboxPage(scenario);
    const cases: Record<string, Case> = {};
    for (const item of page.cases)
      cases[inboxCaseKey(item.agentId, item.id)] = item;
    return { live: false as const, scenario, ...page, cases };
  },
  component: InboxPage,
});

function InboxPage() {
  const page = Route.useLoaderData();
  return page.live ? (
    <LiveInboxPage directory={page.directory} seed={page.seed} />
  ) : (
    <SeededInboxPage page={page} />
  );
}

function LiveInboxPage({
  seed,
  directory,
}: Readonly<{
  seed: readonly ServerMessage[] | null;
  directory: CaseDirectory;
}>) {
  const organizationId = useOrganizationId();
  const { items, cases } = useLiveInbox(seed, directory);
  const { item } = Route.useSearch();
  const navigate = Route.useNavigate();
  const markRead = (keys: string[]) => {
    void markLiveInboxRead(organizationId, keys).catch(() => undefined);
  };

  return (
    <Inbox
      cases={cases}
      items={items}
      onMarkAllRead={() =>
        markRead(items.filter((entry) => entry.unread).map((entry) => entry.id))
      }
      onSelect={(next) => {
        void navigate({
          search: next ? { item: next } : {},
          replace: true,
        });
        const selected = items.find((entry) => entry.id === next);
        if (next && selected?.unread) markRead([next]);
      }}
      selectedId={item}
    />
  );
}

function SeededInboxPage({
  page,
}: Readonly<{
  page: {
    scenario: InboxScenario;
    items: readonly InboxItem[];
    asOf: string;
    cases: InboxCases;
  };
}>) {
  const { item } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();

  return (
    <Inbox
      cases={page.cases}
      items={page.items}
      onMarkAllRead={() => {
        void markInboxRead(page.scenario, { kind: "all", asOf: page.asOf })
          .then(() => router.invalidate())
          .catch(() => undefined);
      }}
      onSelect={(next) => {
        void navigate({
          search: next ? { item: next } : {},
          replace: true,
        });
        const selected = page.items.find((entry) => entry.id === next);
        if (next && selected?.unread) {
          void markInboxRead(page.scenario, { kind: "items", ids: [next] })
            .then(() => router.invalidate())
            .catch(() => undefined);
        }
      }}
      selectedId={item}
    />
  );
}
