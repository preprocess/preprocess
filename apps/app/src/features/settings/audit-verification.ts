// The audit chain's last verification (GET /audit-events/verification), run
// by the daily anchor job. Read by the audit log's Integrity row and by the
// Owners' sidebar notice, which share its query.

import { queryOptions } from "@tanstack/react-query";

import { orgApi } from "../auth/client";

export type AuditVerification = {
  ok: boolean;
  checkedThroughSeq: number;
  checkedThroughDay?: string | null;
  firstBreak?: { seq: number; day?: string | null };
  verifiedAt: string;
} | null;

export const auditVerificationQuery = (organizationId: string) =>
  queryOptions({
    queryKey: ["audit-verification", organizationId],
    meta: { notices: ["settings:audit-logs"] },
    queryFn: () =>
      orgApi<AuditVerification>(organizationId, "/audit-events/verification"),
  });

const utcDay = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** A UTC day (YYYY-MM-DD) as "Dec 2". */
export const formatDay = (day: string) =>
  utcDay.format(new Date(`${day}T00:00:00Z`));

/** Where the chain broke, as the Integrity row and the notice say it. */
export const breakDetail = ({
  seq,
  day,
}: NonNullable<NonNullable<AuditVerification>["firstBreak"]>) =>
  day
    ? `Event #${seq} on ${formatDay(day)} doesn't match its signed manifest.`
    : `Event #${seq} doesn't match its signed manifest.`;
