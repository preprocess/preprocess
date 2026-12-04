// The routes, in their own file because pages print links with them and the
// App imports the pages (fixtures/routes.ts in Effect UI's guide).
import { Effect, Schema } from "effect";
import { Route } from "effect/ui";

import { CASE_STATUSES } from "../../shared/case";
import { CASES_GROUPINGS, CASES_VIEWS } from "../../shared/search";

const list = Schema.optional(Schema.Array(Schema.String));

export const AppRoute = Route.union({
  // The list's whole search lives in the URL, as in the app
  // (case-inbox-search.ts). n, seed and sortMode pick the benchmark dataset.
  Cases: Route.make("/", {
    search: {
      env: Schema.Literals(["production", "previews"]).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("production" as const)),
      ),
      view: Schema.Literals(CASES_VIEWS).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("all" as const)),
      ),
      group: Schema.Literals(CASES_GROUPINGS).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("status" as const)),
      ),
      q: Schema.optional(Schema.String),
      agent: list,
      status: Schema.optional(Schema.Array(Schema.Literals(CASE_STATUSES))),
      awaiting: list,
      unassigned: list,
      sort: Schema.Literals(["updatedAt", "createdAt"]).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("updatedAt" as const)),
      ),
      dir: Schema.Literals(["desc", "asc"]).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("desc" as const)),
      ),
      n: Schema.optional(Schema.String),
      seed: Schema.optional(Schema.String),
      sortMode: Schema.optional(Schema.String),
    },
  }),
  Case: Route.make("/case/:id", { params: { id: Schema.String } }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;
