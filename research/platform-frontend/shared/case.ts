// The Case shape and the helpers the list draws with, copied from
// apps/app/src/features/agent-cases/case.ts (ids are plain strings here; the
// app brands them). Shared by both spikes so they render the same data.

export const CASE_STATUSES = ["Waiting", "Active", "Done"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_GROUPS = [
  "Legal",
  "Sales",
  "Review",
  "Support",
  "Compliance",
  "Finance",
  "Ops",
  "Security",
  "Engineering",
  "Design",
  "People",
  "Counsel",
] as const;
export type CaseGroup = (typeof CASE_GROUPS)[number];

export type CaseAssignee = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly groups: readonly string[];
};

export type Case = {
  readonly id: string;
  readonly agentId: string;
  readonly orgId: string;
  readonly title: string | null;
  readonly status: CaseStatus;
  readonly awaiting: readonly string[];
  readonly assignees: readonly CaseAssignee[];
  readonly externalId: string | null;
  readonly costCents: number;
  readonly previewBranch: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

const teamList = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

export function awaitingPhrase(groups: readonly string[]): string | null {
  if (groups.length === 0) return null;
  return `Awaiting ${teamList.format(groups)}`;
}

export function caseTitle(item: Pick<Case, "title" | "externalId" | "id">) {
  return item.title ?? item.externalId ?? item.id;
}

export function caseDisplayId(item: Pick<Case, "externalId" | "id">) {
  return item.externalId ?? item.id;
}

export function unassignedGroups(
  item: Pick<Case, "awaiting" | "assignees">,
): string[] {
  return item.awaiting.filter(
    (group) => !item.assignees.some((person) => person.groups.includes(group)),
  );
}

export function needsAssignmentPhrase(
  item: Pick<Case, "awaiting" | "assignees">,
): string | null {
  const groups = unassignedGroups(item);
  if (groups.length === 0) return null;
  return `No one from ${teamList.format(groups)} is assigned`;
}

export function isCaseStatus(value: string): value is CaseStatus {
  return (CASE_STATUSES as readonly string[]).includes(value);
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export function formatCost(cents: number): string {
  return usd.format(cents / 100);
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

export function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateFormat.format(date);
}

const assigneeList = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

export function assigneesLabel(assignees: readonly CaseAssignee[]) {
  return assignees.length > 0
    ? assigneeList.format(assignees.map((assignee) => assignee.name))
    : "No assignee";
}
