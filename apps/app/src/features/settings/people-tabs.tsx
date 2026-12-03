"use client";

import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

const TABS = [
  { to: "/settings/organization/members", label: "Members" },
  { to: "/settings/organization/groups", label: "Groups" },
] as const;

/** People: Members and Groups as tabs of one settings page. */
export function PeopleTabs({
  selected,
  children,
}: {
  selected: (typeof TABS)[number]["label"];
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-8">
      <Tabs
        aria-label="People"
        onSelect={(index) => {
          const tab = TABS[index];
          if (tab) void navigate({ to: tab.to });
        }}
        selectedIndex={TABS.findIndex((tab) => tab.label === selected)}
        stretch="mobile"
        variant="contained"
      >
        {TABS.map((tab, index) => (
          <TabsItem index={index} key={tab.to} label={tab.label} />
        ))}
      </Tabs>
      {children}
    </div>
  );
}
