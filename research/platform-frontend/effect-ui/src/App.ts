// The root: holds the route and picks the page (fixtures/App.ts).
import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CasePage } from "./CasePage";
import { CasesPage } from "./CasesPage";
import { AppRoute } from "./routes";

const AppNavigation = Router.navigable(AppRoute);

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedBackToCases: {},
});

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
}).make({
  init: ($) => ({ route: $.props.route }),
  update: ($, message) =>
    AppMessage.match(message, {
      ChangedRoute: ({ route }) => ({ route }),
      ClickedBackToCases: () =>
        $.run(AppNavigation.Cases.push().pipe(Command.asNoop)),
    }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route }),
    ),
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Effect UI`)],
  // Keyed by printPath, so a search change updates the page in place.
  view: (h, { route }) =>
    AppRoute.match(route, {
      Cases: (route) =>
        CasesPage(h, { key: AppRoute.printPath(route), props: { route } }),
      Case: (route) =>
        CasePage(h, {
          key: AppRoute.printPath(route),
          props: { id: route.params.id },
        }),
      NotFound: () =>
        h.section
          .class("flex flex-col gap-3 p-6")
          .children(
            h.p("Page not found"),
            h.button
              .attr("type", "button")
              .on("click", AppMessage.ClickedBackToCases())
              .children("Back to cases"),
          ),
    }),
});
