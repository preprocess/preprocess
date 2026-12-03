import {
  Banner,
  BannerDescription,
  BannerTitle,
} from "@preprocess/ui/components/banner";
import {
  CheckboxGroup,
  CheckboxItem,
} from "@preprocess/ui/components/checkbox-group";
import { InputCopy } from "@preprocess/ui/components/input-copy";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/pre245-glyphs")({
  component: GlyphsPage,
});

const statuses = ["success", "warning", "error", "info"] as const;
const scopes = ["Read cases", "Write cases", "Deploy agents"];

function GlyphsPage() {
  const [checked, setChecked] = useState<string[]>(["Read cases"]);
  return (
    <div className="flex flex-col gap-8 p-8" data-testid="pre245">
      <section className="flex max-w-80 flex-col gap-2" data-testid="checkbox">
        <CheckboxGroup
          checkedIndices={
            new Set(
              scopes.flatMap((scope, index) =>
                checked.includes(scope) ? [index] : [],
              ),
            )
          }
        >
          {scopes.map((scope, index) => (
            <CheckboxItem
              checked={checked.includes(scope)}
              index={index}
              key={scope}
              label={scope}
              onToggle={() =>
                setChecked((current) =>
                  current.includes(scope)
                    ? current.filter((item) => item !== scope)
                    : [...current, scope],
                )
              }
            />
          ))}
        </CheckboxGroup>
      </section>
      <section className="flex max-w-96 flex-col gap-4" data-testid="copy">
        <InputCopy
          label="Organization ID"
          value="org_01m8xhdyqafqdv25dcjgy5pwq0"
        />
        <InputCopy
          label="API URL"
          value="https://api.preprocess.com"
          variant="button"
        />
      </section>
      <section
        className="grid max-w-[720px] grid-cols-2 gap-3"
        data-testid="banners"
      >
        {statuses.flatMap((status) =>
          (["low", "high"] as const).map((contrast) => (
            <Banner contrast={contrast} key={status + contrast} status={status}>
              <BannerTitle>{status} banner</BannerTitle>
              <BannerDescription>contrast="{contrast}"</BannerDescription>
            </Banner>
          )),
        )}
      </section>
    </div>
  );
}
