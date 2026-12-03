"use client";

import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";

export type ObservabilityTab = "runs" | "logs";

const LABEL: Record<ObservabilityTab, string> = {
  runs: "Runs",
  logs: "Logs",
};

/**
 * Pill tabs bound to `?tab=`. A tab paints at once and the URL follows, so a
 * switch never waits on the router.
 */
export function ObservabilityTabs({
  tabs,
  selected,
  children,
}: {
  tabs: readonly ObservabilityTab[];
  selected: ObservabilityTab;
  children: (tab: ObservabilityTab) => ReactNode;
}) {
  const navigate = useNavigate();
  const [shown, setShown] = useState(selected);
  const [routed, setRouted] = useState(selected);
  if (selected !== routed) {
    setRouted(selected);
    setShown(selected);
  }
  return (
    <div className="flex flex-col gap-8">
      <div className="w-max">
        <Tabs
          aria-label="Observability"
          onSelect={(index) => {
            const tab = tabs[index];
            if (!tab) return;
            setShown(tab);
            void navigate({
              to: ".",
              search: (prev: Record<string, unknown>) => ({ ...prev, tab }),
              replace: true,
              resetScroll: false,
            });
          }}
          selectedIndex={Math.max(0, tabs.indexOf(shown))}
        >
          {tabs.map((tab, index) => (
            <TabsItem index={index} key={tab} label={LABEL[tab]} />
          ))}
        </Tabs>
      </div>
      {children(shown)}
    </div>
  );
}
