import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";

// A navigation that resolves within the warm budget (content in 300 ms)
// shows nothing.
const SHOW_AFTER_MS = 300;
const TRICKLE_MS = 200;
// The bar fills, then fades; it leaves the tree once both are done.
const FINISH_MS = 400;

type Bar = { value: number; finishing: boolean } | null;

/**
 * A hairline across the top of the window while a navigation waits on a
 * loader or a route chunk. Reloads of the current page, such as the
 * invalidation after a write, don't count: only a location the router hasn't
 * resolved yet.
 */
export function NavigationProgress() {
  const navigating = useRouterState({
    select: (state) =>
      state.status === "pending" &&
      state.location.href !== state.resolvedLocation?.href,
  });
  const [bar, setBar] = useState<Bar>(null);

  useEffect(() => {
    if (!navigating) {
      setBar((current) => current && { value: 1, finishing: true });
      return;
    }
    const show = setTimeout(
      () => setBar({ value: 0.15, finishing: false }),
      SHOW_AFTER_MS,
    );
    const trickle = setInterval(
      () =>
        setBar(
          (current) =>
            current && {
              value: current.value + (0.9 - current.value) * 0.12,
              finishing: false,
            },
        ),
      TRICKLE_MS,
    );
    return () => {
      clearTimeout(show);
      clearInterval(trickle);
    };
  }, [navigating]);

  const finishing = bar?.finishing ?? false;
  useEffect(() => {
    if (!finishing) return;
    const hide = setTimeout(() => setBar(null), FINISH_MS);
    return () => clearTimeout(hide);
  }, [finishing]);

  if (!bar) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-[2147483647] h-0.5"
    >
      <div
        className="h-full origin-left bg-[var(--switch-on)] transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-opacity"
        style={{
          transform: `scaleX(${bar.value})`,
          opacity: bar.finishing ? 0 : 1,
          transitionDelay: bar.finishing ? "0ms, 150ms" : undefined,
        }}
      />
    </div>
  );
}
