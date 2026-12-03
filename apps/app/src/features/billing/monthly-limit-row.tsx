"use client";

// The spending limit's one editor (PRE-222): Owners and Admins set the monthly
// limit in Policies › Guardrails. An empty field removes the limit.

import { LoadingButton } from "@preprocess/ui/components/loading-button";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";
import {
  actionErrorMessage,
  SettingsRow,
  SettingsTextField,
} from "../settings/kit";

export function MonthlyLimitRow({ limitUsd }: { limitUsd: number | null }) {
  const organizationId = useOrganizationId();
  const queryClient = useQueryClient();
  const saved = limitUsd?.toString() ?? "";
  const [text, setText] = useState(saved);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setText(saved), [saved]);

  return (
    <SettingsRow
      description={
        error ? (
          <span className="text-destructive" role="alert">
            {actionErrorMessage(error, "Could not change the limit.")}
          </span>
        ) : undefined
      }
      label="Monthly limit"
      value={
        <span className="relative flex w-full items-center sm:w-40">
          <span
            aria-hidden
            className="pointer-events-none absolute left-2.5 text-muted-foreground"
          >
            $
          </span>
          <SettingsTextField
            aria-label="Monthly limit in US dollars"
            className="w-full pl-6"
            inputMode="decimal"
            onChange={(event) => setText(event.target.value)}
            placeholder="No limit"
            value={text}
          />
        </span>
      }
    >
      <LoadingButton
        className="w-full sm:w-auto"
        disabled={text.trim() === saved}
        onAction={async () => {
          setError(null);
          const next = text.trim() === "" ? null : Number(text);
          if (next !== null && !(next >= 0))
            throw new Error("Enter an amount in US dollars.");
          await orgApi(organizationId, "/spending/limit", {
            method: "PUT",
            body: JSON.stringify({ limitUsd: next }),
          });
          await queryClient.invalidateQueries({
            queryKey: ["spending", organizationId],
          });
        }}
        onError={setError}
        size="compact"
      >
        Save
      </LoadingButton>
    </SettingsRow>
  );
}
