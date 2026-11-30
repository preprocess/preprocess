// Policies › Sandboxes (spec 3): the largest size the guardrail allows (its
// only editor), the sizes and presets agents choose from in code, and which
// agents declare a sandbox. Owners and Admins change the largest size;
// Developers read.

import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { LoadingButton } from "@preprocess/ui/components/loading-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@preprocess/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@preprocess/ui/components/table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { SandboxesArt } from "../../components/empty-art";
import { shortDeploymentId } from "../agents/agent-store";
import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";
import { ErrorLine } from "../settings/guardrails-panel";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsError,
  SettingsRow,
  SettingsRows,
  SettingsSection,
  SettingsSkeletonRows,
} from "../settings/kit";
import { SANDBOX_SIZE_OPTIONS } from "../settings/sandbox-sizes";
import { useSettingsRole } from "../settings/use-role";

type Size = "small" | "medium" | "large";
type Preset = "standard" | "node" | "python" | "python-data";

type SandboxAgent = {
  id: string;
  slug: string;
  preset: Preset;
  size: Size;
  deployment: string;
};

type Sandboxes = {
  maxSize: Size | null;
  customEnvironments: boolean;
  sizes: { size: Size; vcpu: number; memoryGib: number; diskGb: number }[];
  agents: SandboxAgent[];
};

const PRESETS: { preset: Preset; name: string; detail: string }[] = [
  {
    preset: "standard",
    name: "Standard",
    detail: "Debian with bash, curl and git",
  },
  { preset: "node", name: "Node", detail: "Node.js 24 and npm" },
  { preset: "python", name: "Python", detail: "Python 3 and pip" },
  {
    preset: "python-data",
    name: "Python data",
    detail:
      "Python with pandas, NumPy, Polars, DuckDB, PyArrow, SciPy, Matplotlib and openpyxl",
  },
];

const ANY_SIZE = "any";

const sizeName = (size: Size) => size[0].toUpperCase() + size.slice(1);

function Chip({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
      {children}
    </code>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return (
    <code className="font-mono text-caption text-foreground">{children}</code>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return (
    <p className="px-1 pt-3 text-caption text-muted-foreground">{children}</p>
  );
}

function LargestSize({
  saved,
  canEdit,
}: {
  saved: Size | null;
  canEdit: boolean;
}) {
  const organizationId = useOrganizationId();
  const queryClient = useQueryClient();
  const value = saved ?? ANY_SIZE;
  const [draft, setDraft] = useState<string>(value);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setDraft(value), [value]);
  return (
    <>
      <SettingsRow
        description="Larger sizes wait for approval"
        label="Largest size"
        value={
          <Select
            disabled={!canEdit}
            onValueChange={(next) => setDraft(next)}
            value={draft}
          >
            <SelectTrigger aria-label="Largest size" className="w-72" />
            <SelectContent>
              <SelectItem index={0} value={ANY_SIZE}>
                Any size
              </SelectItem>
              {SANDBOX_SIZE_OPTIONS.map((option, index) => (
                <SelectItem
                  index={index + 1}
                  key={option.value}
                  value={option.value}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        {canEdit ? (
          <LoadingButton
            disabled={draft === value}
            onAction={async () => {
              setError(null);
              await orgApi(organizationId, "/guardrails/sandbox-size", {
                method: "PUT",
                body: JSON.stringify({
                  size: draft === ANY_SIZE ? null : draft,
                }),
              });
              await Promise.all(
                [
                  "sandboxes",
                  "guardrails",
                  "deployments",
                  "guardrail-requests",
                ].map((key) =>
                  queryClient.invalidateQueries({
                    queryKey: [key, organizationId],
                  }),
                ),
              );
            }}
            onError={setError}
            size="compact"
          >
            Save
          </LoadingButton>
        ) : null}
      </SettingsRow>
      <ErrorLine error={error} fallback="Could not change the largest size." />
    </>
  );
}

function AgentsTable({ agents }: { agents: SandboxAgent[] }) {
  const navigate = useNavigate();
  return (
    <SettingsCard table>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Agent</TableHead>
            <TableHead>Preset</TableHead>
            <TableHead>Size</TableHead>
            <TableHead>Deployment</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agents.map((agent, index) => (
            <TableRow
              className="cursor-pointer"
              index={index}
              key={agent.id}
              onClick={() =>
                void navigate({
                  to: "/agents/$agentId",
                  params: { agentId: agent.slug },
                })
              }
            >
              <TableCell>{agent.slug}</TableCell>
              <TableCell>
                <Mono>{agent.preset}</Mono>
              </TableCell>
              <TableCell>{sizeName(agent.size)}</TableCell>
              <TableCell className="text-muted-foreground">
                <Mono>{shortDeploymentId(agent.deployment)}</Mono>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SettingsCard>
  );
}

export function SandboxesSection() {
  const organizationId = useOrganizationId();
  const role = useSettingsRole();
  const canEdit = role === "owner" || role === "admin";
  const sandboxes = useQuery({
    queryKey: ["sandboxes", organizationId],
    meta: { notices: ["settings:sandboxes"] },
    queryFn: () => orgApi<Sandboxes>(organizationId, "/sandboxes"),
  });
  const data = sandboxes.data;

  return (
    <SettingsSection
      description="Each agent declares its preset and size in code. Larger sizes wait for an Owner or Admin."
      title="Sandboxes"
    >
      {sandboxes.isError ? (
        <SettingsError error={sandboxes.error} />
      ) : !data ? (
        <SettingsSkeletonRows count={4} />
      ) : (
        <>
          <SettingsRows>
            <LargestSize canEdit={canEdit} saved={data.maxSize} />
            {data.sizes.map((size) => (
              <SettingsRow
                description={`${size.vcpu} vCPU · ${size.memoryGib} GiB memory · ${size.diskGb} GB disk`}
                key={size.size}
                label={sizeName(size.size)}
              >
                <Chip>size: "{size.size}"</Chip>
              </SettingsRow>
            ))}
          </SettingsRows>
          <Caption>Agents using a sandbox</Caption>
          {data.agents.length ? (
            <AgentsTable agents={data.agents} />
          ) : (
            <SettingsEmpty
              art={<SandboxesArt />}
              description="None declares one in code."
              title="No agents use a sandbox"
            />
          )}
          <Caption>Presets</Caption>
          <SettingsRows>
            {PRESETS.map((preset) => (
              <SettingsRow
                description={preset.detail}
                key={preset.preset}
                label={
                  preset.preset === "standard" ? (
                    <span className="flex items-center gap-2">
                      {preset.name}
                      <Badge size="compact">Default</Badge>
                    </span>
                  ) : (
                    preset.name
                  )
                }
              >
                <Chip>preset: "{preset.preset}"</Chip>
              </SettingsRow>
            ))}
            <SettingsRow
              description="Your own setup steps on a preset"
              label={
                <span className="flex items-center gap-2">
                  Custom environments
                  <Badge size="compact">Team</Badge>
                </span>
              }
            >
              {data.customEnvironments ? (
                <Chip>setup</Chip>
              ) : role === "owner" ? (
                <Button
                  render={<Link to="/settings/organization/billing" />}
                  size="compact"
                  variant="secondary"
                >
                  See plans
                </Button>
              ) : null}
            </SettingsRow>
          </SettingsRows>
        </>
      )}
    </SettingsSection>
  );
}
