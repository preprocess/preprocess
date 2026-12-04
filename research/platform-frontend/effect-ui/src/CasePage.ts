// The minimal case page: the case's title and id, read from the same live
// entry the list watches.
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";

import { caseTitle } from "../../shared/case";
import { LiveCases } from "./live-cases";
import { AppRoute } from "./routes";
import { MEDIUM, type } from "./views";

export const CasePage = Html.component({
  name: "CasePage",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { cases: { query: LiveCases, args: () => ({}) } },
})
  .make({
    init: () => ({}),
    update: ($) => $.model,
    head: () => [Head.title("Case")],
    view: (h) => {
      const result = h.queries.cases;
      const item = AsyncResult.isSuccess(result)
        ? result.value.get(h.props.id)
        : undefined;
      return h.div
        .class("flex flex-col gap-3 p-6")
        .attrs({ "data-bench": "case-page", "data-id": h.props.id })
        .children(
          h.a
            .class(`${type.caption} text-muted-foreground`)
            .attr("href", AppRoute.Cases.href())
            .children("← Cases"),
          h.h1
            .class(`${type.body} text-foreground`)
            .style(MEDIUM)
            .children(item ? caseTitle(item) : h.props.id),
          h.p
            .class(`${type.caption} text-muted-foreground`)
            .children(h.props.id),
        );
    },
  })
  .pipe(Component.provide(LiveCases.layer));
