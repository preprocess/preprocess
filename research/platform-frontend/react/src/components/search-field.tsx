// SettingsSearchField from apps/app/src/features/settings/kit.tsx, with the
// benchmark's data-bench hook on the input.
import { SearchIcon, XIcon } from "@preprocess/ui/lib/icons";
import { useShape } from "@preprocess/ui/lib/shape-context";
import { useSize } from "@preprocess/ui/lib/size-context";
import { cn } from "@preprocess/ui/lib/utils";
import { useRef } from "react";

export function SearchField({
  value,
  onChange,
  label,
  placeholder = "Search",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  const shape = useShape();
  const sizes = useSize();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div
      className={cn(
        "group/search flex w-full cursor-text items-center gap-2 px-2.5 transition-colors duration-80",
        sizes.control,
        "bg-hover hover:bg-active focus-within:bg-card focus-within:hover:bg-card",
        shape.input,
        className,
      )}
      onMouseDown={(event) => {
        if (event.target === inputRef.current) return;
        if ((event.target as HTMLElement).closest("button")) return;
        event.preventDefault();
        inputRef.current?.focus();
      }}
    >
      <SearchIcon
        aria-hidden="true"
        className="shrink-0 text-muted-foreground transition-colors duration-80 group-focus-within/search:text-foreground"
        size={sizes.icon}
      />
      <input
        aria-label={label}
        autoComplete="off"
        autoCorrect="off"
        className={cn(
          "min-w-0 flex-1 rounded-none bg-transparent font-[inherit] text-foreground outline-none placeholder:text-muted-foreground",
          sizes.field,
        )}
        data-bench="search"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            onChange("");
          }
        }}
        placeholder={placeholder}
        ref={inputRef}
        spellCheck={false}
        type="text"
        value={value}
      />
      {value ? (
        <button
          aria-label="Clear search"
          className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:outline-1 focus-visible:outline-(--focus-ring)"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
          type="button"
        >
          <XIcon size={14} />
        </button>
      ) : null}
    </div>
  );
}
