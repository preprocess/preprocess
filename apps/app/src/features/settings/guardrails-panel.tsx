"use client";

// Guardrail requests (spec 5), shared by Policies and the agent pages: only an
// Owner or Admin loosens a guardrail, and their change is the approval; anyone
// else, and a deployment that asks for more, files a request.

import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { LoadingButton } from "@preprocess/ui/components/loading-button";
import { XIcon } from "@preprocess/ui/lib/icons";
import type { SandboxSize } from "@preprocess/sdk/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";
import {
  actionErrorMessage,
  SettingsTextField,
  formatRelative,
  SettingsRow,
  SettingsRows,
} from "./kit";
import { shortDeploymentId } from "../agents/agent-store";
import { useCanAdminister } from "./use-role";

export type Rules = { allow: string[]; block: string[] };
export type Change =
  | { kind: "network"; hosts: string[] }
  | { kind: "secret"; secret: string }
  | { kind: "mcp"; server: string }
  | { kind: "spending_limit"; limitUsd: number | null }
  | { kind: "sandbox_size"; size: SandboxSize };
type Status = "pending" | "approved" | "rejected";

export type GuardrailRequest = {
  id: string;
  agent: string | null;
  deployment: string | null;
  change: Change;
  reason: string | null;
  status: Status;
  requestedBy: { type: string; id: string };
  decidedAt: string | null;
  createdAt: string;
};
const PATTERN =
  /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const usd = (value: number) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD" });

export const describeChange = (change: Change) => {
  switch (change.kind) {
    case "network":
      return `Reach ${change.hosts.join(", ")}`;
    case "secret":
      return `Give its code the secret ${change.secret}`;
    case "mcp":
      return `Use the MCP server ${change.server}`;
    case "spending_limit":
      return change.limitUsd === null
        ? "Remove the spending limit"
        : `Set the spending limit to ${usd(change.limitUsd)}`;
    case "sandbox_size":
      return `Allow sandboxes up to ${change.size[0].toUpperCase()}${change.size.slice(1)}`;
  }
};

/** Member display names by user id. */
export function useMemberNames(organizationId: string) {
  const members = useQuery({
    queryKey: ["members", organizationId, "names"],
    meta: { notices: ["directory", "settings:members"] },
    queryFn: () =>
      orgApi<{ userId: string; name: string }[]>(organizationId, "/members"),
  });
  return new Map(members.data?.map((m) => [m.userId, m.name]));
}

/** Every guardrail request in the organization, newest first. */
export function useGuardrailRequests() {
  const organizationId = useOrganizationId();
  return useQuery({
    queryKey: ["guardrail-requests", organizationId],
    meta: { notices: ["settings:guardrails"] },
    queryFn: () =>
      orgApi<GuardrailRequest[]>(organizationId, "/guardrail-requests"),
  });
}

/** Approves or rejects a request, then refreshes what the change touches. */
export function useDecideRequest() {
  const organizationId = useOrganizationId();
  const queryClient = useQueryClient();
  return async (id: string, verdict: "approve" | "reject") => {
    await orgApi(organizationId, `/guardrail-requests/${id}/${verdict}`, {
      method: "POST",
    });
    await Promise.all(
      [
        "guardrail-requests",
        "guardrails",
        "spending",
        "sandboxes",
        "deployments",
        "agent-network",
      ].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key, organizationId] }),
      ),
    );
  };
}

/**
 * Requests as rows, with Approve and Reject for Owners and Admins on the
 * pending ones. The row named by `highlight` (a `?request=` link) is marked
 * and scrolled into view.
 */
export function RequestRows({
  requests,
  highlight,
}: {
  requests: GuardrailRequest[];
  highlight?: string;
}) {
  const organizationId = useOrganizationId();
  const canDecide = useCanAdminister();
  const names = useMemberNames(organizationId);
  const decide = useDecideRequest();
  const [error, setError] = useState<unknown>(null);
  const highlighted = useRef<HTMLDivElement>(null);
  const shown = requests.some((r) => r.id === highlight);
  useEffect(() => {
    if (!shown) return;
    // Sections above may still be loading and push the row down.
    const timer = setTimeout(
      () => highlighted.current?.scrollIntoView({ block: "center" }),
      400,
    );
    return () => clearTimeout(timer);
  }, [shown]);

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
                request.agent ? `Agent ${request.agent}` : "All agents",
                `asked by ${
                  request.requestedBy.type === "person"
                    ? (names.get(request.requestedBy.id) ?? "a member")
                    : request.requestedBy.type === "deployment"
                      ? `deployment ${shortDeploymentId(request.requestedBy.id)}`
                      : "an API key"
                }`,
                formatRelative(request.createdAt),
                request.reason ? `“${request.reason}”` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              label={describeChange(request.change)}
            >
              {request.status === "pending" && canDecide ? (
                <>
                  <LoadingButton
                    onAction={() => {
                      setError(null);
                      return decide(request.id, "reject");
                    }}
                    onError={setError}
                    variant="secondary"
                  >
                    Reject
                  </LoadingButton>
                  <LoadingButton
                    onAction={() => {
                      setError(null);
                      return decide(request.id, "approve");
                    }}
                    onError={setError}
                  >
                    Approve
                  </LoadingButton>
                </>
              ) : request.status === "pending" ? (
                <Badge color="amber">Waiting for an Owner or Admin</Badge>
              ) : (
                <Badge color={request.status === "approved" ? "green" : "gray"}>
                  {request.status === "approved" ? "Approved" : "Rejected"}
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

export function ErrorLine({
  error,
  fallback,
}: {
  error: unknown;
  fallback: string;
}) {
  return error ? (
    <p className="pl-1 text-caption text-destructive" role="alert">
      {actionErrorMessage(error, fallback)}
    </p>
  ) : null;
}

export function PatternList({
  label,
  empty,
  patterns,
  disabled,
  onChange,
}: {
  label: string;
  empty: string;
  patterns: string[];
  disabled: boolean;
  onChange: (patterns: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const add = () => {
    const pattern = text.trim().toLowerCase();
    if (!PATTERN.test(pattern)) return setInvalid(true);
    if (!patterns.includes(pattern)) onChange([...patterns, pattern]);
    setText("");
  };
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <div className="flex items-center justify-between gap-4">
        <span className="text-body text-foreground">{label}</span>
        {patterns.length === 0 ? (
          <span className="text-caption text-muted-foreground">{empty}</span>
        ) : null}
      </div>
      {patterns.length ? (
        <ul className="flex flex-wrap gap-2">
          {patterns.map((pattern) => (
            <li key={pattern}>
              <Badge color="gray">
                <span className="font-mono">{pattern}</span>
                {disabled ? null : (
                  <button
                    aria-label={`Remove ${pattern}`}
                    className="ml-1 inline-flex text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      onChange(patterns.filter((p) => p !== pattern))
                    }
                    type="button"
                  >
                    <XIcon size={12} />
                  </button>
                )}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {disabled ? null : (
        <form
          className="flex items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <div className="flex flex-1 flex-col gap-1">
            <SettingsTextField
              aria-invalid={invalid}
              aria-label={`${label} a host`}
              onChange={(event) => {
                setInvalid(false);
                setText(event.target.value);
              }}
              placeholder="api.example.com or *.example.com"
              value={text}
            />
            {invalid ? (
              <span className="pl-1 text-caption text-destructive">
                Use a host like api.example.com or *.example.com.
              </span>
            ) : null}
          </div>
          <Button type="submit" variant="secondary">
            Add
          </Button>
        </form>
      )}
    </div>
  );
}
