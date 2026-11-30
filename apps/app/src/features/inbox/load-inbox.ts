import { currentScenario } from "../../scenarios/current-scenario";
import type { Case } from "../agent-cases/case";
import { getOrgCase } from "../agent-cases/list-org-cases";
import { loadApiInbox } from "./inbox-api";
import {
  createInboxStore,
  type InboxLoad,
  type InboxScenario,
} from "./inbox-seed";
import type { InboxCounts, MarkReadSelector } from "./notification";

export type { InboxLoad } from "./inbox-seed";

// The "live" scenario, and every build outside dev, read the API; the inbox
// page reads live sync (live-inbox.ts). The seeded scenarios are a
// development aid: their store lives per runtime (server render and
// browser), so reads reset on a full page load.
const inboxStore = createInboxStore();

export function resetInboxStore() {
  inboxStore.reset();
}

/** The inbox and its unread count, for the sidebar's first render and Home. */
export function loadInbox(): Promise<InboxLoad> {
  const scenario = currentScenario().inbox;
  if (scenario === "live") return loadApiInbox();
  return Promise.resolve(inboxStore.load(scenario));
}

/** A seeded inbox page: the inbox and the cases its items link to. */
export async function loadInboxPage(
  scenario: InboxScenario,
): Promise<InboxLoad & { cases: Case[] }> {
  const page = inboxStore.load(scenario);
  const linked = await Promise.all(
    page.items.flatMap((item) =>
      item.link?.kind === "case"
        ? [getOrgCase(item.link.agentId, item.link.caseId)]
        : [],
    ),
  );
  return { ...page, cases: linked.filter((item) => item !== null) };
}

/** Marks a seeded inbox's items read. */
export function markInboxRead(
  scenario: InboxScenario,
  selector: MarkReadSelector,
): Promise<InboxCounts> {
  return Promise.resolve(inboxStore.markRead(scenario, selector));
}
