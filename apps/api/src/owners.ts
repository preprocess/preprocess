// Every organization keeps at least one Owner, and it may have several
// (PRE-231). Better Auth counts Owners and then writes, with nothing between
// the two, so two requests that each take away an Owner (two Owners demoting,
// removing or leaving at once) could each count the other and leave none. One
// lock per organization, held until the request's transaction commits, puts
// them in turn: the second counts after the first has written.

import type { SystemTx } from "@preprocess/db/client";
import { member } from "@preprocess/db/schema/auth";
import { APIError } from "better-auth/api";
import { and, count, eq, ne, sql } from "drizzle-orm";

export const lockOwners = (tx: SystemTx, organizationId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`owners:${organizationId}`}, 0))`,
  );

// The Owners besides `memberId`, counted under the lock, so the count stays
// true until this request commits.
export const otherOwners = async (
  tx: SystemTx,
  organizationId: string,
  memberId: string,
) => {
  await lockOwners(tx, organizationId);
  const [{ others = 0 } = {}] = await tx
    .select({ others: count() })
    .from(member)
    .where(
      and(
        eq(member.organizationId, organizationId),
        eq(member.role, "owner"),
        ne(member.id, memberId),
      ),
    );
  return others;
};

// Refuses a change that would take the Owner role from `memberId` (removing,
// demoting or leaving) when no other Owner would remain. Counting the other
// Owners rather than reading this member's role keeps it right for any member.
export const keepAnOwner = async (
  tx: SystemTx,
  organizationId: string,
  memberId: string,
) => {
  if ((await otherOwners(tx, organizationId, memberId)) === 0)
    throw new APIError("BAD_REQUEST", {
      code: "LAST_OWNER",
      message:
        "An organization needs at least one Owner. Make someone else an Owner first.",
    });
};
