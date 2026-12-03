"use client";

// Settings › Runtime › Policies (spec amendment 2026-11-28): guardrail
// requests and the spending limit, defaults, network rules and sandboxes on
// one page, each section under its own anchor. Owners and Admins edit,
// Developers read; the spending limit is edited only in Billing, by the Owner.

import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { useIsFetching } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { AllCaughtUpArt, NoResultsArt } from "../../components/empty-art";
import { shortDeploymentId } from "../agents/agent-store";
import { useOrganizationId } from "../auth/auth-context";
import { useBilling, useSpending } from "../billing/billing-api";
import { billingShown } from "../billing/billing-types";
import { MonthlyLimitRow } from "../billing/monthly-limit-row";
import { NetworkSection } from "../developers/network-section";
import { SandboxesSection } from "../developers/sandboxes-overview";
import { DefaultsSection } from "./defaults-panel";
import {
  describeChange,
  ErrorLine,
  useDecideRequest,
  useGuardrailRequests,
  useMemberNames,
  type GuardrailRequest,
} from "./guardrails-panel";
import {
  formatRelative,
  SettingsEmpty,
  SettingsEmptyArtScope,
  SettingsError,
  SettingsRow,
  SettingsRows,
  SettingsSection,
  SettingsSkeletonRows,
} from "./kit";
import type { POLICY_SECTIONS } from "./settings-nav";
import { SettingsStacked } from "./settings-widgets";
import { useSettingsRole } from "./use-role";

type Status = GuardrailRequest["status"];

const STATUSES: readonly { value: Status; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

function Anchor({
  id,
  children,
}: {
  id: (typeof POLICY_SECTIONS)[number]["id"];
  children: ReactNode;
}) {
  return (
    <div className="scroll-mt-8" id={id}>
      {children}
    </div>
  );
}

// Sections load on their own, so the browser's jump to a #section lands
// before the sections above it have their height; jump again once they have.
function useScrollToSectionOnLoad(skip: boolean) {
  const hash = useRouterState({ select: (state) => state.location.hash });
  const fetching = useIsFetching();
  const done = useRef(skip);
  useEffect(() => {
    if (done.current || fetching > 0) return;
    done.current = true;
    if (hash) document.getElementById(hash)?.scrollIntoView();
  }, [fetching, hash]);
}

export function PoliciesPanel({ request }: { request?: string }) {
  useScrollToSectionOnLoad(Boolean(request));
  return (
    <SettingsEmptyArtScope>
      <SettingsStacked>
        <Anchor id="guardrails">
          <GuardrailsSection highlight={request} />
        </Anchor>
        <Anchor id="defaults">
          <DefaultsSection />
        </Anchor>
        <Anchor id="network">
          <NetworkSection />
        </Anchor>
        <Anchor id="sandboxes">
          <SandboxesSection />
        </Anchor>
      </SettingsStacked>
    </SettingsEmptyArtScope>
  );
}

function GuardrailsSection({ highlight }: { highlight?: string }) {
  const requests = useGuardrailRequests();
  const rows = requests.data ?? [];
  const linked = rows.find((r) => r.id === highlight);
  const [status, setStatus] = useState<Status>(linked?.status ?? "pending");
  useEffect(() => {
    if (linked) setStatus(linked.status);
  }, [linked]);
  const count = (s: Status) => rows.filter((r) => r.status === s).length;
  const shown = rows.filter((r) => r.status === status);

  return (
    <SettingsSection
      description="Requests to loosen a guardrail, from Developers and deployments."
      title="Guardrails"
    >
      <div className={requests.data ? undefined : "hidden"}>
        <Tabs
          aria-label="Request status"
          onSelect={(index) => setStatus(STATUSES[index]?.value ?? "pending")}
          selectedIndex={Math.max(
            0,
            STATUSES.findIndex((option) => option.value === status),
          )}
          stretch="mobile"
          variant="contained"
        >
          {STATUSES.map((option, index) => (
            <TabsItem
              index={index}
              key={option.value}
              label={`${option.label} ${count(option.value)}`}
            />
          ))}
        </Tabs>
      </div>
      {requests.isError ? (
        <SettingsError error={requests.error} />
      ) : requests.isPending ? (
        <SettingsSkeletonRows count={3} />
      ) : shown.length === 0 ? (
        status === "pending" ? (
          <SettingsEmpty
            art={<AllCaughtUpArt />}
            description="All requests are decided."
            title="No pending requests"
          />
        ) : (
          <SettingsEmpty
            art={<NoResultsArt />}
            description={`Guardrail requests that are ${status} appear here.`}
            title={`No ${status} requests`}
          />
        )
      ) : (
        <Requests highlight={highlight} requests={shown} />
      )}
      <SpendingLimit />
    </SettingsSection>
  );
}

function Requests({
  requests,
  highlight,
}: {
  requests: GuardrailRequest[];
  highlight?: string;
}) {
  const role = useSettingsRole();
  const canDecide = role === "owner" || role === "admin";
  const names = useMemberNames(useOrganizationId());
  const decide = useDecideRequest();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = (id: string, verdict: "approve" | "reject") => {
    setError(null);
    setBusy(id);
    decide(id, verdict)
      .catch(setError)
      .finally(() => setBusy(null));
  };
  const highlighted = useRef<HTMLDivElement>(null);
  const shown = requests.some((r) => r.id === highlight);
  useEffect(() => {
    if (shown) highlighted.current?.scrollIntoView({ block: "center" });
  }, [shown]);

  const who = (request: GuardrailRequest) =>
    request.requestedBy.type === "person"
      ? names.get(request.requestedBy.id)
      : request.requestedBy.type === "deployment"
        ? `Deployment ${shortDeploymentId(request.requestedBy.id)}`
        : "an API key";

  return (
    <>
      <SettingsRows>
        {requests.map((request) => (
          <div
            className={request.id === highlight ? "bg-selected" : undefined}
            id={`request-${request.id}`}
            key={request.id}
            ref={request.id === highlight ? highlighted : undefined}
          >
            <SettingsRow
              description={[
                request.agent,
                who(request),
                formatRelative(request.createdAt),
                request.reason ? `“${request.reason}”` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              label={describeChange(request.change)}
            >
              {request.status !== "pending" ? (
                <Badge
                  color={request.status === "approved" ? "green" : "gray"}
                  variant="dot"
                >
                  {request.status === "approved" ? "Approved" : "Rejected"}
                </Badge>
              ) : canDecide ? (
                <>
                  <Button
                    disabled={busy === request.id}
                    onClick={() => run(request.id, "reject")}
                    size="compact"
                    variant="ghost"
                  >
                    Reject
                  </Button>
                  <Button
                    disabled={busy === request.id}
                    onClick={() => run(request.id, "approve")}
                    size="compact"
                    variant="secondary"
                  >
                    Approve
                  </Button>
                </>
              ) : (
                <Badge color="amber" variant="dot">
                  Pending
                </Badge>
              )}
            </SettingsRow>
          </div>
        ))}
      </SettingsRows>
      <ErrorLine error={error} fallback="Could not decide the request." />
    </>
  );
}

const usd = (value: number) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD" });

const wholeUsd = (value: number) => usd(value).replace(/\.00$/, "");

const monthOf = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
  });

// The limit's value and this month's spend. The Owner edits it in Billing;
// where this organization has no Billing page, the Owner edits it here.
function SpendingLimit() {
  const role = useSettingsRole();
  const owner = role === "owner";
  const spending = useSpending(true);
  const billing = useBilling();
  const hasBilling = Boolean(billing.data && billingShown(billing.data));
  const data = spending.data;
  if (spending.isError) return <SettingsError error={spending.error} />;
  if (!data) return <SettingsSkeletonRows count={1} />;
  return (
    <SettingsRows>
      <SettingsRow
        description={
          owner ? "Resets on the 1st, UTC" : "Owner only, in Billing"
        }
        label="Spending limit"
        value={
          <span className="flex flex-col">
            <span>
              {data.limitUsd === null
                ? "No limit"
                : `${wholeUsd(data.limitUsd)} a month`}
            </span>
            <span className="text-caption text-muted-foreground">
              {`${usd(data.spentUsd)} spent in ${monthOf(data.month)}`}
            </span>
          </span>
        }
      >
        {owner && hasBilling ? (
          <Button
            render={
              <Link hash="spending" to="/settings/organization/billing" />
            }
            size="compact"
            variant="secondary"
          >
            Edit in Billing
          </Button>
        ) : null}
      </SettingsRow>
      {owner && billing.data !== undefined && !hasBilling ? (
        <MonthlyLimitRow limitUsd={data.limitUsd} />
      ) : null}
    </SettingsRows>
  );
}
