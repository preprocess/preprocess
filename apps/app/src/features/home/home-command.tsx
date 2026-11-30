import { Button } from "@preprocess/ui/components/button";
import { Check, Copy } from "@preprocess/ui/lib/icons";
import { cn } from "@preprocess/ui/lib/utils";
import { useState } from "react";

/** A command with a copy button, on Home's cards and setup steps. */
export function CommandRow({
  command,
  onCopy,
  prompt = false,
}: Readonly<{ command: string; onCopy: () => void; prompt?: boolean }>) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className={cn(
        "home-tint flex w-0 min-w-full items-center gap-1 pr-0.5 pl-3",
        prompt ? "h-9 rounded-[12px]" : "h-8 rounded-full",
      )}
    >
      {prompt ? (
        <span
          aria-hidden="true"
          className="font-mono text-[12px] text-muted-foreground"
        >
          $
        </span>
      ) : null}
      <code
        className="min-w-0 flex-1 truncate bg-transparent font-mono text-[12px] text-foreground"
        title={command}
      >
        {command}
      </code>
      <Button
        aria-label={copied ? "Copied" : "Copy command"}
        onClick={() => {
          onCopy();
          void navigator.clipboard.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
        size="icon-compact"
        variant="ghost"
      >
        {copied ? <Check strokeWidth={1.15} /> : <Copy strokeWidth={1.15} />}
      </Button>
    </div>
  );
}
