import { createFileRoute, useRouterState } from "@tanstack/react-router";

import { TracePage } from "../../../../features/observability/trace-page";
import {
  currentSettingsPage,
  deniedTo,
} from "../../../../features/settings/settings-nav";
import {
  SettingsChrome,
  SettingsPageHeader,
} from "../../../../features/settings/settings-widgets";
import { SettingsNoAccess } from "../../../../features/settings/sso-shared";
import { useSettingsRole } from "../../../../features/settings/use-role";

export const Route = createFileRoute(
  "/settings/organization_/observability/$runId",
)({
  validateSearch: (
    search: Record<string, unknown>,
  ): { span?: string; agent?: string } => ({
    ...(typeof search.span === "string" && { span: search.span }),
    ...(typeof search.agent === "string" && { agent: search.agent }),
  }),
  component: RunTrace,
});

// A run's trace, a detail page in the settings shell under Observability.
function RunTrace() {
  const { runId } = Route.useParams();
  const { span, agent } = Route.useSearch();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const page = currentSettingsPage(pathname);
  const denied = deniedTo(page, useSettingsRole());
  return (
    <SettingsChrome wide={page?.wide}>
      {denied ? (
        <div className="flex flex-col gap-12">
          <SettingsPageHeader
            detail={
              <p className="text-caption text-muted-foreground">
                {page?.group}
              </p>
            }
            title={page?.label ?? ""}
          />
          <SettingsNoAccess />
        </div>
      ) : (
        <TracePage agent={agent} runId={runId} span={span} />
      )}
    </SettingsChrome>
  );
}
