import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type CaseRow, CaseStore, cursorOf, type ListFilter, parseCursor } from "../src/Case/CaseStore.ts";
import { CasesDatabase } from "./CasesDatabase.ts";

const COLUMNS =
  "case_id AS caseId, org_id AS orgId, agent_id AS agentId, title, status, assignees, pending_approvals AS pendingApprovals, messages, last_message AS lastMessage, updated_at AS updatedAt, version";

type Raw = Omit<CaseRow, "assignees"> & { assignees: string };
const decodeRow = (raw: Raw): CaseRow => ({ ...raw, assignees: JSON.parse(raw.assignees) });

/** org, agents and status as SQL, with their bindings. Agents go as one JSON array (D1 caps bindings at 100). */
const where = (filter: ListFilter) => {
  const sql = ["org_id = ?"];
  const binds: Array<string | number> = [filter.orgId];
  if (filter.agents !== null) {
    sql.push("agent_id IN (SELECT value FROM json_each(?))");
    binds.push(JSON.stringify(filter.agents));
  }
  if (filter.status !== null) {
    sql.push("status = ?");
    binds.push(filter.status);
  }
  return { sql, binds };
};

export const D1CaseStore = Layer.effect(
  CaseStore,
  Effect.gen(function* () {
    const db = yield* Cloudflare.D1.QueryDatabase(yield* CasesDatabase);
    const page = (sql: Array<string>, binds: Array<string | number>, { after, take }: { after: string | undefined; take: number }) => {
      if (after !== undefined) {
        const from = parseCursor(after);
        sql.push("(updated_at < ? OR (updated_at = ? AND case_id < ?))");
        binds.push(from.updatedAt, from.updatedAt, from.caseId);
      }
      return db
        .prepare(`SELECT ${COLUMNS} FROM cases WHERE ${sql.join(" AND ")} ORDER BY updated_at DESC, case_id DESC LIMIT ?`)
        .bind(...binds, take + 1)
        .all<Raw>()
        .pipe(
          Effect.map(({ results }) => {
            const entries = results.slice(0, take).map(decodeRow);
            return { entries, cursor: results.length > take ? cursorOf(entries[take - 1]!) : null };
          }),
          Effect.orDie,
        );
    };
    return {
      upsert: (rows) =>
        rows.length === 0
          ? Effect.void
          : db
              .batch(
                rows.map((r) =>
                  db
                    .prepare(
                      `INSERT INTO cases (case_id, org_id, agent_id, title, status, assignees, pending_approvals, messages, last_message, updated_at, version)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT (case_id) DO UPDATE SET org_id = excluded.org_id, agent_id = excluded.agent_id, title = excluded.title,
                         status = excluded.status, assignees = excluded.assignees, pending_approvals = excluded.pending_approvals,
                         messages = excluded.messages, last_message = excluded.last_message, updated_at = excluded.updated_at, version = excluded.version
                       WHERE excluded.version > cases.version`,
                    )
                    .bind(r.caseId, r.orgId, r.agentId, r.title, r.status, JSON.stringify(r.assignees), r.pendingApprovals, r.messages, r.lastMessage, r.updatedAt, r.version),
                ),
              )
              .pipe(Effect.asVoid, Effect.orDie),
      remove: (caseIds) =>
        caseIds.length === 0
          ? Effect.void
          : db
              .prepare("DELETE FROM cases WHERE case_id IN (SELECT value FROM json_each(?))")
              .bind(JSON.stringify(caseIds))
              .run()
              .pipe(Effect.asVoid, Effect.orDie),
      list: (filter, request) => {
        const { sql, binds } = where(filter);
        return page(sql, binds, request);
      },
      inbox: (filter, request) => {
        const { sql, binds } = where(filter);
        sql.push("status NOT IN ('completed', 'failed', 'cancelled')");
        sql.push("(pending_approvals > 0 OR EXISTS (SELECT 1 FROM json_each(cases.assignees) WHERE value = ?))");
        binds.push(filter.userId);
        return page(sql, binds, request);
      },
      counts: (filter) => {
        const { sql, binds } = where(filter);
        return db
          .prepare(`SELECT status, count(*) AS count FROM cases WHERE ${sql.join(" AND ")} GROUP BY status`)
          .bind(...binds)
          .all<{ status: CaseRow["status"]; count: number }>()
          .pipe(Effect.map(({ results }) => results), Effect.orDie);
      },
    };
  }),
);
