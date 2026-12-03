"use client";

import { Button } from "@preprocess/ui/components/button";
import {
  DropdownContent,
  DropdownLabel,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@preprocess/ui/components/dropdown";
import { MenuItem } from "@preprocess/ui/components/menu-item";
import { Tooltip } from "@preprocess/ui/components/tooltip";
import {
  AsyncActionAbortError,
  LoadingButton,
} from "@preprocess/ui/components/loading-button";
import { FileIcon, FilterIcon, Plus, XIcon } from "@preprocess/ui/lib/icons";
import { SizeProvider } from "@preprocess/ui/lib/size-context";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  canOpenInput,
  CASE_INPUT_FAMILIES,
  familyLabel,
  familyOf,
  type CaseInputFamily,
} from "./case-input-kind";
import { SettingsSearchField } from "../settings/kit";
import { filesFromZip } from "./case-input-zip";
import { CaseWorkSkeleton } from "./case-room-skeleton";
import type { CaseFile } from "./case-api";
import type { ApprovalDecision } from "./case-room-state";
import { CaseInputContext, INPUT_TAB, useCaseInput } from "./case-input-tabs";
import type { CaseInputSample } from "./flue-lab-input-samples";
export type CaseInputItem = {
  readonly id: string;
  readonly file: File;
  readonly family: CaseInputFamily;
  readonly url: string;
  readonly parentId?: string;
  /** Set when the item is an attached case file, which its own list shows. */
  readonly caseFileId?: string;
};

export type CaseFiles = {
  readonly files: readonly CaseFile[];
  readonly attach?: (files: readonly File[]) => Promise<ApprovalDecision>;
  /** Downloads an attached file so the viewers can open it. */
  readonly open?: (file: CaseFile) => Promise<File>;
};

export type CaseInputWorkspaceProps = {
  readonly idPrefix?: string;
  readonly samples?: ReadonlyArray<CaseInputSample>;
  /**
   * The files attached to the case, and attaching more, for people who work
   * the case while it isn't cancelled.
   */
  readonly caseFiles?: CaseFiles;
  readonly activeId?: string;
  readonly onActiveIdChange?: (id: string) => void;
  readonly openIds?: readonly string[];
  readonly onOpenIdsChange?: (ids: string[]) => void;
  readonly onOpenItem?: (id: string) => void;
  readonly onOpenItemInBackground?: (ids: readonly string[]) => void;
  readonly onOpenItemInOtherPane?: (ids: readonly string[]) => void;
  readonly hidden?: boolean;
  readonly children?: ReactNode;
};

export type InputListClick = {
  readonly additive: boolean;
  readonly range: boolean;
};

export function clickFromPointer(event: {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}): InputListClick {
  return {
    additive: event.metaKey || event.ctrlKey,
    range: event.shiftKey,
  };
}

function idsBetween(
  visibleIds: readonly string[],
  fromId: string,
  toId: string,
): string[] {
  const from = visibleIds.indexOf(fromId);
  const to = visibleIds.indexOf(toId);
  if (from === -1 || to === -1) return [toId];
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  return visibleIds.slice(start, end + 1);
}

export function nextInputListSelection(input: {
  readonly visibleIds: readonly string[];
  readonly selectedIds: readonly string[];
  readonly anchorId: string | null;
  readonly rangeEndId: string | null;
  readonly id: string;
  readonly click: InputListClick;
}): {
  readonly selectedIds: string[];
  readonly anchorId: string | null;
  readonly rangeEndId: string | null;
} {
  const { visibleIds, selectedIds, anchorId, rangeEndId, id, click } = input;
  if (click.range) {
    const fromId = anchorId ?? id;
    const region = rangeEndId ? idsBetween(visibleIds, fromId, rangeEndId) : [];
    const topId = region[0];
    if (rangeEndId && topId && id === topId) {
      const drop = new Set(region);
      const remaining = selectedIds.filter((value) => !drop.has(value));
      return {
        selectedIds: remaining,
        anchorId: remaining.includes(fromId) ? fromId : null,
        rangeEndId: null,
      };
    }
    const rangeIds = idsBetween(visibleIds, fromId, id);
    return {
      selectedIds: click.additive
        ? unionIds(selectedIds, rangeIds)
        : [...rangeIds],
      anchorId: fromId,
      rangeEndId: id === fromId ? null : id,
    };
  }
  if (click.additive) {
    return {
      selectedIds: selectedIds.includes(id)
        ? selectedIds.filter((value) => value !== id)
        : [...selectedIds, id],
      anchorId: id,
      rangeEndId: null,
    };
  }
  return { selectedIds: [id], anchorId: id, rangeEndId: null };
}

function unionIds(
  current: readonly string[],
  added: readonly string[],
): string[] {
  const next = [...current];
  for (const id of added) {
    if (!next.includes(id)) next.push(id);
  }
  return next;
}

function visibleItemIds(
  rows: readonly {
    item: CaseInputItem;
    children?: readonly CaseInputItem[];
  }[],
): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    ids.push(row.item.id);
    if (!row.children) continue;
    for (const child of row.children) ids.push(child.id);
  }
  return ids;
}

async function itemsFromSamples(
  samples: ReadonlyArray<CaseInputSample>,
): Promise<CaseInputItem[]> {
  const next: CaseInputItem[] = [];
  for (const sample of samples) {
    const body =
      typeof sample.body === "string"
        ? sample.body
        : new Uint8Array(sample.body);
    const file = new File([body], sample.name, { type: sample.type });
    const family = familyOf(sample.name, sample.type);
    const item: CaseInputItem = {
      id: sample.id,
      file,
      family,
      url: family === "archive" ? "" : URL.createObjectURL(file),
    };
    next.push(item);
    if (family !== "archive") continue;
    const members = await filesFromZip(file);
    for (const member of members) {
      next.push(itemFromFile(member.file, item.id));
    }
  }
  return next;
}

function itemFromFile(file: File, parentId?: string): CaseInputItem {
  const family = familyOf(file.name, file.type);
  return {
    id: crypto.randomUUID(),
    file,
    family,
    url: family === "archive" ? "" : URL.createObjectURL(file),
    parentId,
  };
}

async function itemsFromFiles(
  files: FileList | File[],
): Promise<CaseInputItem[]> {
  const next: CaseInputItem[] = [];
  for (const file of Array.from(files)) {
    const item = itemFromFile(file);
    next.push(item);
    if (item.family !== "archive") continue;
    const members = await filesFromZip(file);
    for (const member of members) {
      next.push(itemFromFile(member.file, item.id));
    }
  }
  return next;
}

function isTabDrag(transfer: DataTransfer | null) {
  const types = transfer?.types;
  if (!types) return false;
  return Array.from(types).includes("application/x-case-file-tab");
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function useOptionalList(
  value: readonly string[] | undefined,
  onChange: ((ids: string[]) => void) | undefined,
): [string[], (next: string[] | ((current: string[]) => string[])) => void] {
  const [uncontrolled, setUncontrolled] = useState<string[]>([]);
  const isControlled = value !== undefined;
  const current = isControlled ? [...value] : uncontrolled;
  const set = (next: string[] | ((prev: string[]) => string[])) => {
    const resolved = typeof next === "function" ? next(current) : next;
    if (!isControlled) setUncontrolled(resolved);
    onChange?.(resolved);
  };
  return [current, set];
}

function useOptionalId(
  value: string | undefined,
  onChange: ((id: string) => void) | undefined,
  fallback: string,
): [string, (next: string | ((current: string) => string)) => void] {
  const [uncontrolled, setUncontrolled] = useState(fallback);
  const isControlled = value !== undefined;
  const current = isControlled ? value : uncontrolled;
  const set = (next: string | ((prev: string) => string)) => {
    const resolved = typeof next === "function" ? next(current) : next;
    if (!isControlled) setUncontrolled(resolved);
    onChange?.(resolved);
  };
  return [current, set];
}
export function CaseInputWorkspace({
  idPrefix = "case-input",
  samples,
  caseFiles,
  activeId: activeIdProp,
  onActiveIdChange,
  openIds: openIdsProp,
  onOpenIdsChange,
  onOpenItem,
  onOpenItemInBackground,
  onOpenItemInOtherPane,
  hidden = false,
  children,
}: CaseInputWorkspaceProps) {
  const [items, setItems] = useState<CaseInputItem[]>([]);
  const [itemsReady, setItemsReady] = useState(!samples?.length);
  const [openIds, setOpenIds] = useOptionalList(openIdsProp, onOpenIdsChange);
  const [activeId, setActiveId] = useOptionalId(
    activeIdProp,
    onActiveIdChange,
    INPUT_TAB,
  );
  const [query, setQuery] = useState("");
  const [familyFilter, setFamilyFilter] = useState<CaseInputFamily[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [rangeEndId, setRangeEndId] = useState<string | null>(null);

  useEffect(() => {
    if (!samples?.length) {
      setItemsReady(true);
      return;
    }
    let cancelled = false;
    let created: CaseInputItem[] = [];
    setItemsReady(false);
    setOpenIds([]);
    setActiveId(INPUT_TAB);
    setSelectedIds([]);
    setAnchorId(null);
    setRangeEndId(null);
    void itemsFromSamples(samples).then((seeded) => {
      created = seeded;
      if (cancelled) {
        for (const item of seeded) {
          if (item.url) URL.revokeObjectURL(item.url);
        }
        return;
      }
      setItems(seeded);
      setItemsReady(true);
    });
    return () => {
      cancelled = true;
      for (const item of created) {
        if (item.url) URL.revokeObjectURL(item.url);
      }
    };
  }, [samples]);

  const addFiles = (files: FileList | File[]) => {
    void itemsFromFiles(files).then((next) => {
      if (next.length === 0) return;
      setItems((current) => [...current, ...next]);
    });
  };

  const openableItem = (id: string) => {
    const item = items.find((entry) => entry.id === id);
    if (!item || !canOpenInput(item.file.name, item.file.type)) return null;
    return item;
  };

  const openItem = (id: string) => {
    if (!openableItem(id)) return;
    if (onOpenItem) {
      onOpenItem(id);
      return;
    }
    setOpenIds((current) =>
      current.includes(id) ? current : [...current, id],
    );
    setActiveId(id);
  };

  // An attached file downloads once, then opens like any input item.
  const [pendingOpen, setPendingOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingOpen || !items.some((item) => item.id === pendingOpen)) return;
    setPendingOpen(null);
    openItem(pendingOpen);
  }, [items, pendingOpen]);
  const open = caseFiles?.open;
  const openCaseFile = open
    ? async (file: CaseFile) => {
        const id = `case-file:${file.id}`;
        if (!items.some((item) => item.id === id)) {
          const item = {
            ...itemFromFile(await open(file)),
            id,
            caseFileId: file.id,
          };
          setItems((current) =>
            current.some((entry) => entry.id === id)
              ? current
              : [...current, item],
          );
        }
        setPendingOpen(id);
      }
    : undefined;

  const openableIds = (ids: readonly string[]) =>
    ids.filter((id) => openableItem(id));

  const openItemInBackground = (ids: readonly string[]) => {
    const next = openableIds(ids);
    if (next.length === 0) return;
    if (onOpenItemInBackground) {
      onOpenItemInBackground(next);
      return;
    }
    setOpenIds((current) => {
      let open = current;
      for (const id of next) {
        if (!open.includes(id)) open = [...open, id];
      }
      return open;
    });
  };

  const openItemInOtherPane = onOpenItemInOtherPane
    ? (ids: readonly string[]) => {
        const next = openableIds(ids);
        if (next.length === 0) return;
        onOpenItemInOtherPane(next);
      }
    : undefined;

  const openTabs = openIds
    .map((id) => items.find((item) => item.id === id))
    .filter(
      (item): item is CaseInputItem =>
        item != null && canOpenInput(item.file.name, item.file.type),
    );

  const availableFamilies = useMemo(() => {
    const present = new Set(
      items.filter((item) => !item.caseFileId).map((item) => item.family),
    );
    return CASE_INPUT_FAMILIES.filter((family) => present.has(family));
  }, [items]);

  const visibleRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (item: CaseInputItem) => {
      if (familyFilter.length > 0 && !familyFilter.includes(item.family)) {
        return false;
      }
      if (!needle) return true;
      return [item.file.name, familyLabel(item.family)].some((value) =>
        value.toLowerCase().includes(needle),
      );
    };
    const rows: {
      item: CaseInputItem;
      children?: readonly CaseInputItem[];
    }[] = [];
    for (const item of items) {
      if (item.parentId || item.caseFileId) continue;
      if (item.family === "archive") {
        const children = items.filter((child) => child.parentId === item.id);
        const visibleChildren = children.filter(matches);
        if (!matches(item) && visibleChildren.length === 0) continue;
        rows.push({
          item,
          children:
            matches(item) && familyFilter.length === 0 && !needle
              ? children
              : visibleChildren,
        });
        continue;
      }
      if (matches(item)) rows.push({ item });
    }
    return rows;
  }, [familyFilter, items, query]);

  const selectItem = (id: string, click: InputListClick) => {
    const next = nextInputListSelection({
      visibleIds: visibleItemIds(visibleRows),
      selectedIds,
      anchorId,
      rangeEndId,
      id,
      click,
    });
    setSelectedIds(next.selectedIds);
    setAnchorId(next.anchorId);
    setRangeEndId(next.rangeEndId);
  };

  return (
    <CaseInputContext.Provider
      value={{
        idPrefix,
        items,
        openTabs,
        query,
        setQuery,
        familyFilter,
        setFamilyFilter,
        availableFamilies,
        visibleRows,
        itemsReady,
        selectedIds,
        selectItem,
        addFiles,
        caseFiles,
        openCaseFile,
        openItem,
        openItemInBackground,
        openItemInOtherPane,
      }}
    >
      <div
        className="flex h-full min-h-0 flex-col bg-surface-2"
        data-testid="case-input-workspace"
        hidden={hidden}
      >
        {children ?? <CaseInputPane id={activeId} />}
      </div>
    </CaseInputContext.Provider>
  );
}
function FileFamilyFilter({
  families,
  selected,
  onChange,
}: {
  families: readonly CaseInputFamily[];
  selected: readonly CaseInputFamily[];
  onChange: (next: CaseInputFamily[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const checkedIndices = families.flatMap((family, index) =>
    selected.includes(family) ? [index] : [],
  );
  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <Tooltip content="Filter by type" side="bottom">
        <DropdownTrigger
          aria-label="Filter files"
          render={
            <Button
              active={open}
              size="icon-compact"
              type="button"
              variant={selected.length > 0 ? "secondary" : "ghost"}
            />
          }
        >
          <FilterIcon aria-hidden="true" />
        </DropdownTrigger>
      </Tooltip>
      <DropdownContent
        align="end"
        checkedIndices={checkedIndices}
        className="w-44"
      >
        <DropdownLabel>Type</DropdownLabel>
        {families.map((family, index) => {
          const checked = selected.includes(family);
          return (
            <MenuItem
              checked={checked}
              index={index}
              key={family}
              label={familyLabel(family)}
              onSelect={() =>
                onChange(
                  checked
                    ? selected.filter((value) => value !== family)
                    : [...selected, family],
                )
              }
            />
          );
        })}
        {selected.length > 0 ? (
          <>
            <DropdownSeparator />
            <MenuItem
              index={families.length}
              label="Clear filter"
              onSelect={() => onChange([])}
            />
          </>
        ) : null}
      </DropdownContent>
    </DropdownMenu>
  );
}
/** Files are at most 100 MB, and the API attaches at most 20 at a time. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_ATTACH = 20;

function AddCaseFilesButton({
  disabled,
  onPick,
}: Readonly<{ disabled: boolean; onPick: (files: File[]) => void }>) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        disabled={disabled}
        leadingIcon={Plus}
        onClick={() => inputRef.current?.click()}
        size="compact"
        type="button"
        variant="ghost"
      >
        Add files
      </Button>
      <input
        aria-label="Add files to the case"
        className="hidden"
        multiple
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])];
          event.target.value = "";
          if (picked.length > 0) onPick(picked);
        }}
        ref={inputRef}
        type="file"
      />
    </>
  );
}

/**
 * Files picked for the case and not yet attached. Attaching uploads each one,
 * attaches them, and reloads the room; the agent gets them on its next run.
 */
function StagedCaseFiles({
  files,
  onChange,
  attach,
}: Readonly<{
  files: readonly File[];
  onChange: (files: File[]) => void;
  attach: (files: readonly File[]) => Promise<ApprovalDecision>;
}>) {
  const [error, setError] = useState<string | null>(null);
  const [attached, setAttached] = useState(false);
  if (files.length === 0)
    return attached ? (
      <p className="shrink-0 px-4 pb-2 text-body text-muted-foreground">
        Attached. Rerun hands the new files to the agent.
      </p>
    ) : null;

  const submit = async () => {
    setError(null);
    const tooLarge = files.find((file) => file.size > MAX_FILE_BYTES);
    if (tooLarge) {
      setError(`${tooLarge.name} is over 100 MB, the most a file can be.`);
      throw new AsyncActionAbortError();
    }
    if (files.length > MAX_ATTACH) {
      setError("Attach up to 20 files at a time.");
      throw new AsyncActionAbortError();
    }
    let result: ApprovalDecision;
    try {
      result = await attach(files);
    } catch {
      setError("Could not attach the files. Try again.");
      throw new AsyncActionAbortError();
    }
    if (!result.ok) {
      setError(result.message);
      throw new AsyncActionAbortError();
    }
    setAttached(true);
    onChange([]);
  };

  return (
    <div className="flex shrink-0 flex-col gap-1.5 px-4 pb-3">
      <ul className="flex flex-col gap-1">
        {files.map((file, index) => (
          <li
            className="flex items-center gap-2 text-body"
            key={`${file.name}-${index}`}
          >
            <FileIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate text-foreground">
              {file.name}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatSize(file.size)}
            </span>
            <Button
              aria-label={`Remove ${file.name}`}
              onClick={() => onChange(files.filter((_, at) => at !== index))}
              size="icon-compact"
              type="button"
              variant="ghost"
            >
              <XIcon aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {error ? (
        <p className="text-body text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button
          onClick={() => {
            setError(null);
            onChange([]);
          }}
          size="compact"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
        <LoadingButton
          className="w-auto shrink-0"
          onAction={submit}
          pendingLabel="Attaching"
          size="compact"
          successLabel="Attached"
        >
          {files.length === 1
            ? "Attach 1 file"
            : `Attach ${files.length} files`}
        </LoadingButton>
      </div>
    </div>
  );
}

const CaseInputList = lazy(() =>
  import("./case-input-body").then((module) => ({
    default: module.CaseInputList,
  })),
);
const CaseInputFilePane = lazy(() =>
  import("./case-input-body").then((module) => ({
    default: module.CaseInputFilePane,
  })),
);

export function CaseInputPane({
  id,
  idPrefix: idPrefixProp,
}: {
  readonly id: string;
  readonly idPrefix?: string;
}) {
  const {
    idPrefix: contextPrefix,
    query,
    setQuery,
    familyFilter,
    setFamilyFilter,
    availableFamilies,
    addFiles,
    caseFiles,
  } = useCaseInput();
  const idPrefix = idPrefixProp ?? contextPrefix;
  const [staged, setStaged] = useState<File[]>([]);
  const attach = caseFiles?.attach;

  if (id !== INPUT_TAB) {
    return (
      <Suspense fallback={<CaseWorkSkeleton shape="rows" />}>
        <CaseInputFilePane id={id} idPrefix={idPrefix} />
      </Suspense>
    );
  }

  return (
    <div
      aria-labelledby={`${idPrefix}-tab-${INPUT_TAB}`}
      className="flex min-h-0 flex-1 flex-col outline-none"
      id={`${idPrefix}-panel-${INPUT_TAB}`}
      onDragOver={(event) => {
        if (isTabDrag(event.dataTransfer)) return;
        event.preventDefault();
      }}
      onDrop={(event) => {
        if (isTabDrag(event.dataTransfer)) return;
        event.preventDefault();
        if (attach)
          setStaged((current) => [...current, ...event.dataTransfer.files]);
        else addFiles(event.dataTransfer.files);
      }}
      role="tabpanel"
    >
      <SizeProvider size="compact">
        <div className="flex shrink-0 items-center gap-1 px-2 pb-2">
          <SettingsSearchField
            className="min-w-0"
            label="Search files"
            onChange={setQuery}
            placeholder="Search files"
            value={query}
          />
          <FileFamilyFilter
            families={availableFamilies}
            onChange={setFamilyFilter}
            selected={familyFilter}
          />
          <AddCaseFilesButton
            disabled={!attach}
            onPick={(picked) => setStaged((current) => [...current, ...picked])}
          />
        </div>
      </SizeProvider>
      {attach ? (
        <StagedCaseFiles attach={attach} files={staged} onChange={setStaged} />
      ) : null}
      <div className="relative min-h-0 flex-1">
        <Suspense fallback={<CaseWorkSkeleton shape="rows" />}>
          <CaseInputList />
        </Suspense>
      </div>
    </div>
  );
}
