import type { SyncAgent, SyncCase } from "@preprocess/sync/protocol";

import type { ApiHomeCard, HomeBase, HomeData } from "./home-types";

// The part of Home's data (PRE-178) the tab works out from its live sync
// rows (docs/design/11-live-sync.md, Home): today's case counts, the newest
// cases, the activity chart, each agent's hourly starts and whether it is
// live, and the cards that only count cases or agents. No imports past the
// sync protocol, so the API's tests check it against GET /home on the same
// data. Only live Home imports it, so it loads with Home's page code.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const blankCard = (card: ApiHomeCard["card"], kind: ApiHomeCard["kind"]) => ({
  id: card,
  card,
  kind,
  agent: null,
  name: null,
  count: null,
  at: null,
  deploy: null,
});

// Setup's "first case" step: the first production case of the first agent.
const firstProductionCase = (
  cases: readonly SyncCase[],
  agentId: string | null,
) => {
  let first: SyncCase | null = null;
  for (const row of cases)
    if (
      row.agentId === agentId &&
      row.environment === "production" &&
      (!first || row.createdAt < first.createdAt)
    )
      first = row;
  return first && { id: first.id };
};

/**
 * Home from the server's part and the person's synced cases and agents (the
 * ones they may see), as of `now`. GET /home without omit=synced answers
 * the same from Postgres.
 */
export function homeFromRows(
  base: HomeBase,
  cases: readonly SyncCase[],
  agents: readonly SyncAgent[],
  now: number,
): HomeData {
  const { roles } = base;
  const manager = roles.owner || roles.admin;
  const builds = manager || roles.developer;
  const since = now - DAY;
  const at = (iso: string) => Date.parse(iso);
  const slot = (time: number) =>
    Math.min(23, Math.floor((time - since) / HOUR));
  const finished = (row: SyncCase, status: SyncCase["status"]) =>
    row.status === status && at(row.updatedAt) >= since;

  // Owners, Admins and Developers see every agent; anyone else the agents
  // their groups have grants on, which are the agents they hold rows of.
  const seesCases = builds || agents.length > 0;
  const today = seesCases
    ? {
        running: cases.filter((row) => row.status === "running").length,
        waiting: cases.filter((row) => row.status === "waiting").length,
        done: cases.filter((row) => finished(row, "completed")).length,
        failed: cases.filter((row) => finished(row, "failed")).length,
        deploys: base.deploys,
      }
    : null;

  const recent = seesCases
    ? {
        items: cases
          .filter((row) => row.environment === "production")
          .sort((a, b) => at(b.updatedAt) - at(a.updatedAt))
          .slice(0, 5)
          .map((row) => ({
            id: row.id,
            agent: { id: row.agentId, slug: row.agentSlug },
            title: row.title,
            status: row.status,
            updatedAt: row.updatedAt,
          })),
      }
    : null;

  let activity: HomeData["activity"] = null;
  if (builds) {
    const hours = Array.from({ length: 24 }, () => ({
      started: 0,
      done: 0,
      failed: 0,
    }));
    for (const row of cases) {
      const created = at(row.createdAt);
      if (created >= since) hours.at(slot(created))!.started += 1;
      if (row.status !== "completed" && row.status !== "failed") continue;
      if (at(row.updatedAt) < since) continue;
      const end = at(row.completedAt ?? row.updatedAt);
      if (end < since) continue;
      hours.at(slot(end))![row.status === "completed" ? "done" : "failed"] += 1;
    }
    activity = { since: new Date(since).toISOString(), hours };
  }

  const bySlug = new Map(agents.map((agent) => [agent.slug, agent]));
  const startedBy = (slug: string) => {
    const hours = Array.from({ length: 24 }, () => 0);
    for (const row of cases) {
      const created = at(row.createdAt);
      if (row.agentSlug !== slug || created < since) continue;
      const hour = slot(created);
      hours[hour] = (hours.at(hour) ?? 0) + 1;
    }
    return hours;
  };
  const agentsTile = base.agents && {
    total: base.agents.total,
    items: base.agents.items.map((item) => ({
      ...item,
      live: bySlug.get(item.slug)?.production != null,
      hours: startedBy(item.slug),
    })),
  };

  const cards = [...base.cards];
  const failed = cases.filter((row) => finished(row, "failed")).length;
  if (roles.developer && failed > 0) {
    const regression = cards.findIndex(
      (c) => c.card === "review-eval-regression",
    );
    const firstSetup = cards.findIndex((c) => c.kind === "setup");
    const index =
      regression >= 0
        ? regression
        : firstSetup >= 0
          ? firstSetup
          : cards.length;
    cards.splice(index, 0, {
      ...blankCard("review-failed-cases", "broken"),
      count: failed,
    });
  }
  if (
    manager &&
    !agents.some((agent) => !agent.archived) &&
    !base.dismissed.includes("deploy-first-agent")
  ) {
    const firstSetup = cards.findIndex((c) => c.kind === "setup");
    cards.splice(
      firstSetup >= 0 ? firstSetup : cards.length,
      0,
      blankCard("deploy-first-agent", "setup"),
    );
  }

  return {
    roles,
    cards,
    dismissed: base.dismissed,
    agents: agentsTile,
    cases: recent,
    deployed: base.deployed,
    today,
    activity,
    members: base.members,
    setup: base.setup && {
      ...base.setup,
      firstCase: firstProductionCase(cases, base.setup.agent?.id ?? null),
    },
  };
}
