import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@preprocess/ui/components/field";
import { Input, type InputProps } from "@preprocess/ui/components/input";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { cn } from "@preprocess/ui/lib/utils";
import type { ReactNode } from "react";

import { AuthPanel } from "./auth-panel";
import { PreprocessMark } from "./preprocess-mark";

/**
 * The split page sign-in, sign-up and invitations share: the form on the
 * page's own surface, and the branded art on the right. The art drops on
 * narrow screens.
 */
export function AuthLayout({
  title,
  subtitle,
  description,
  children,
  footer,
  terms,
}: {
  /** The headline's first line. */
  title: string;
  /** The headline's second line. */
  subtitle?: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Ends the column with the Terms and Privacy Policy line. */
  terms?: boolean;
}) {
  return (
    <div className="grid h-svh bg-background lg:grid-cols-2">
      <ScrollArea className="h-svh" viewportClassName="scroll-fade h-full">
        <main
          className={cn(
            "flex min-h-svh flex-col items-center",
            terms ? "pt-12 pb-8" : "py-12",
          )}
        >
          <div className="flex w-[min(calc(100%-48px),400px)] flex-1 flex-col">
            <div className="flex flex-1 flex-col justify-center">
              <header className="mb-8 flex flex-col items-start">
                <PreprocessMark className="mb-6 size-7" title="Preprocess" />
                <h1
                  className="text-display tracking-[-0.03em] text-foreground"
                  style={{ fontVariationSettings: fontWeights.medium }}
                >
                  <span className="block">{title}</span>
                  {subtitle ? <span className="block">{subtitle}</span> : null}
                </h1>
                {description ? (
                  <p className="mt-3 text-subtitle text-muted-foreground">
                    {description}
                  </p>
                ) : null}
              </header>
              {children}
              {footer ? (
                <p className="mt-6 text-center text-subtitle text-muted-foreground">
                  {footer}
                </p>
              ) : null}
            </div>
            {terms ? <TermsNotice /> : null}
          </div>
        </main>
      </ScrollArea>
      <div className="relative hidden lg:block">
        <AuthPanel />
      </div>
    </div>
  );
}

/** A labelled input for these forms: Fluid's Field and Input, with the error replacing the hint. */
export function AuthField({
  id,
  label,
  hint,
  error,
  onChange,
  ...input
}: Omit<InputProps, "id" | "onChange"> & {
  id: string;
  label: string;
  hint?: string;
  error?: ReactNode;
  onChange: (value: string) => void;
}) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        aria-invalid={error ? true : undefined}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        {...input}
      />
      {error ? (
        <FieldError>{error}</FieldError>
      ) : hint ? (
        <FieldDescription>{hint}</FieldDescription>
      ) : null}
    </Field>
  );
}

export const authLinkClass =
  "text-foreground underline-offset-4 hover:underline";

/** The click-through acceptance under the sign-in and sign-up forms (PRE-161). */
function TermsNotice() {
  return (
    <p className="pt-8 text-center text-caption text-muted-foreground">
      By continuing, you agree to the{" "}
      <a className={authLinkClass} href="https://preprocess.com/terms">
        Terms
      </a>{" "}
      and{" "}
      <a className={authLinkClass} href="https://preprocess.com/privacy">
        Privacy Policy
      </a>
      .
    </p>
  );
}
