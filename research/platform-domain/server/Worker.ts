import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Case } from "../src/Case/Case.aggregate.ts";
import { DeleteCase } from "../src/Case/DeleteCase.rewrite.ts";
import { CaseId } from "../src/ids.ts";
import { Platform, PlatformHandlers } from "../src/Platform.model.ts";
import { PlatformApi } from "../src/PlatformApi.api.ts";
import { CasesDatabase } from "./CasesDatabase.ts";
import { D1CaseStore } from "./D1CaseStore.ts";
import { SessionLive } from "./SessionLive.ts";

/** The platform on Durable Objects, with the cases table in D1. */
const PlatformLive = SessionLive.pipe(
  Layer.provideMerge(Platform.layer(PlatformHandlers)),
  Layer.provideMerge(D1CaseStore),
  Layer.provideMerge(Layer.mergeAll(DomainCloudflare.layerDurableObjects(), Cloudflare.D1.QueryDatabaseBinding)),
);

const json = (body: unknown) => HttpServerResponse.text(JSON.stringify(body), { contentType: "application/json" });

export default class PlatformWorker extends Cloudflare.Worker<PlatformWorker>()(
  "PlatformWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* PlatformApi;
    const cases = yield* Case;
    const db = yield* Cloudflare.D1.QueryDatabase(yield* CasesDatabase);

    /** Deletes one case and waits until its views, the cases table and its agent's feed reflect it. */
    const deleteCase = (caseId: string) =>
      Effect.gen(function* () {
        const t0 = Date.now();
        const receipt = yield* cases.rewrite(Case.ref(CaseId.make(caseId)), new DeleteCase({}));
        const t1 = Date.now();
        yield* cases.rewritten(receipt, { timeout: "120 seconds" });
        return { rewriteMs: t1 - t0, totalMs: Date.now() - t0 };
      });

    // Bench-only routes beside the Api: none of these would ship.
    const admin = (url: URL) =>
      Effect.gen(function* () {
        const q = (k: string) => url.searchParams.get(k) ?? "";
        switch (url.pathname) {
          case "/admin/count": {
            const { results } = yield* db
              .prepare("SELECT count(*) AS n, coalesce(sum(messages), 0) AS messages FROM cases WHERE org_id = ?")
              .bind(q("org"))
              .all<{ n: number; messages: number }>();
            return json(results[0]);
          }
          case "/admin/row": {
            const { results } = yield* db
              .prepare("SELECT version, messages, status FROM cases WHERE case_id = ?")
              .bind(q("id"))
              .all<{ version: number; messages: number; status: string }>();
            return json(results[0] ?? null);
          }
          case "/admin/seed": {
            // Synthetic rows written straight into the table, to time the list queries at a size
            // the local Domain can't reach through commands in reasonable time.
            const org = q("org");
            const n = Number(q("n"));
            const from = Number(q("from") || 0);
            const agents = Number(q("agents") || 10);
            const statuses = ["queued", "running", "waiting", "completed", "failed", "cancelled"];
            const t0 = Date.now();
            for (let start = from; start < from + n; start += 500) {
              const stmts = [];
              for (let i = start; i < Math.min(from + n, start + 500); i++) {
                stmts.push(
                  db
                    .prepare(
                      "INSERT OR REPLACE INTO cases (case_id, org_id, agent_id, title, status, assignees, pending_approvals, messages, last_message, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    )
                    .bind(
                      `${org}.s${String(i).padStart(7, "0")}`,
                      org,
                      `agent_${i % agents}`,
                      `Synthetic case ${i}`,
                      statuses[i % statuses.length]!,
                      i % 7 === 0 ? '["u_member"]' : "[]",
                      i % 11 === 0 ? 1 : 0,
                      i % 50,
                      "Last message of a synthetic case, about a hundred characters long, like a real thread preview.",
                      1_700_000_000_000 + i * 1000,
                      1,
                    ),
                );
              }
              yield* db.batch(stmts);
            }
            return json({ seeded: n, ms: Date.now() - t0 });
          }
          case "/admin/clear": {
            // Empties one org's rows so a rebuilt CaseIndex has to write them all again.
            const { meta } = yield* db.prepare("DELETE FROM cases WHERE org_id = ?").bind(q("org")).run();
            return json({ deleted: meta.changes });
          }
          case "/admin/delete-case":
            return json(yield* deleteCase(q("id")));
          case "/admin/delete-org": {
            const t0 = Date.now();
            const { results } = yield* db
              .prepare("SELECT case_id AS id FROM cases WHERE org_id = ?")
              .bind(q("org"))
              .all<{ id: string }>();
            const each = yield* Effect.forEach(results, ({ id }) => deleteCase(id), { concurrency: 6 });
            const left = yield* db.prepare("SELECT count(*) AS n FROM cases WHERE org_id = ?").bind(q("org")).all<{ n: number }>();
            return json({
              cases: results.length,
              totalMs: Date.now() - t0,
              perCaseP50: each.map((e) => e.totalMs).sort((a, b) => a - b)[Math.floor(each.length / 2)] ?? null,
              rowsLeft: left.results[0]?.n,
            });
          }
        }
        return HttpServerResponse.text("Not Found", { status: 404 });
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://localhost");
        if (url.pathname.startsWith("/admin/")) return yield* admin(url).pipe(Effect.orDie);
        return yield* api.fetch;
      }),
    };
  }).pipe(Effect.provide(PlatformLive)),
) {}
