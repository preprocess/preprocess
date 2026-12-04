// The browser entry: the synthetic org and its feed (CONTRACT.md), then the
// app mounted with the platform Layers only (01_basics/10_entry-module.ts).
import "./styles.css";

import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import { sortModeFromUrl } from "../../shared/bench-hooks";
import {
  datasetFromUrl,
  generateCases,
  installLiveFeed,
  type Frame,
} from "../../shared/feed";
import { App } from "./App";
import { CaseSync } from "./live-cases";
import { AppRoute } from "./routes";

performance.mark("boot");
sortModeFromUrl();
const { n, seed } = datasetFromUrl();
const initial = generateCases(n, seed);
performance.mark("data-ready");

// The feed calls one function; the sync service may subscribe and leave.
const listeners = new Set<(frame: Frame) => void>();
installLiveFeed(initial, (frame) => {
  for (const listener of listeners) listener(frame);
});

// CaseSync is the app's one connection, so the entry provides it, as
// 04_data/20_stream-queries.ts says of NoteSync.
const Main = BrowserHost.mount(
  App,
  Router.props(AppRoute),
  document.getElementById("app")!,
).pipe(
  Layer.provide([
    // History restore (on by default) encodes every mounted Model and query
    // result into history.state when a push leaves the page: the whole case
    // list. Off, as TanStack Router has no such snapshot; ?restore=1 measures it.
    BrowserRouter.layer({
      routes: AppRoute,
      restore: new URLSearchParams(location.search).get("restore") === "1",
    }),
    CaseSync.local(initial, (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  ]),
);

Layer.launch(Main).pipe(Effect.runFork);
