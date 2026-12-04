// Moves pending audit_outbox rows to each organization's OrgAudit Durable
// Object, then marks them delivered. At-least-once: a crash between the two
// steps resends rows the Durable Object already holds, and it skips them.
import type { OrgAudit, OutboxRow } from "./org-audit.ts";

type Env = { DB: D1Database; ORG_AUDIT: DurableObjectNamespace<OrgAudit> };

export const drainOutbox = async (env: Env, failAfterAppend = false) => {
  const { results } = await env.DB.prepare(
    "select * from audit_outbox where delivered_at is null order by seq limit 500",
  ).all<OutboxRow>();
  const byOrg = Map.groupBy(results, (row) => row.organization_id);
  const appended: Record<string, number> = {};
  for (const [org, rows] of byOrg) {
    const stub = env.ORG_AUDIT.get(env.ORG_AUDIT.idFromName(org));
    appended[org] = (await stub.append(rows)).appended;
  }
  if (failAfterAppend) return { pending: results.length, appended, marked: 0 };
  if (results.length)
    await env.DB.batch(
      results.map((row) =>
        env.DB.prepare("update audit_outbox set delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where seq = ?").bind(row.seq),
      ),
    );
  return { pending: results.length, appended, marked: results.length };
};
