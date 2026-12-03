"use client";

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyPresence,
  EmptyTitle,
} from "@preprocess/ui/components/empty";
import { Button } from "@preprocess/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@preprocess/ui/components/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@preprocess/ui/components/context-menu";
import { FluidHoverHighlight } from "@preprocess/ui/components/fluid-hover-highlight";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import {
  useFluidHover,
  useRegisterFluidHoverItem,
} from "@preprocess/ui/hooks/use-fluid-hover";
import { ChevronDownIcon, DownloadIcon } from "@preprocess/ui/lib/icons";
import { ShapeProvider, useShape } from "@preprocess/ui/lib/shape-context";
import { cn } from "@preprocess/ui/lib/utils";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { canOpenInput, familyLabel, familyOf } from "./case-input-kind";
import { InputTabArt, NoResultsArt } from "../../components/empty-art";
import { CaseInputViewer } from "./case-input-viewer";
import type { CaseFile } from "./case-api";
import { useCaseInput } from "./case-input-tabs";
import {
  clickFromPointer,
  formatSize,
  type CaseInputItem,
  type InputListClick,
} from "./case-input-workspace";
/** An attached case file; a click downloads it and opens it in a viewer. */
function CaseFileListRow({
  file,
  onOpen,
}: {
  file: CaseFile;
  onOpen?: (file: CaseFile) => Promise<void>;
}) {
  const [state, setState] = useState<"idle" | "opening" | "failed">("idle");
  const meta = `${familyLabel(familyOf(file.name, file.contentType))} · ${formatSize(file.size)}`;
  const body = (
    <>
      <span className="truncate text-body text-foreground">{file.name}</span>
      <span className="text-caption text-muted-foreground">
        {state === "opening"
          ? "Opening…"
          : state === "failed"
            ? `${meta} · Could not open this file.`
            : meta}
      </span>
    </>
  );
  if (!onOpen || !canOpenInput(file.name, file.contentType))
    return <li className="flex min-w-0 flex-col px-3 py-1.5">{body}</li>;
  return (
    <li>
      <button
        className="flex w-full min-w-0 flex-col rounded-lg px-3 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover"
        disabled={state === "opening"}
        onClick={() => {
          setState("opening");
          onOpen(file).then(
            () => setState("idle"),
            () => setState("failed"),
          );
        }}
        type="button"
      >
        {body}
      </button>
    </li>
  );
}
/** Hands each list row its slot in the list's fluid hover. */
const RowHoverContext = createContext<
  ((index: number, element: HTMLElement | null) => void) | undefined
>(undefined);

function useRowHover<T extends HTMLElement>(index: number | undefined) {
  const ref = useRef<T>(null);
  useRegisterFluidHoverItem(useContext(RowHoverContext), index, ref);
  return ref;
}

function rowSurfaceClass(
  shapeClass: string,
  selected: boolean,
  menuOpen = false,
) {
  return cn(
    "relative flex w-full min-w-0 cursor-pointer items-center px-3 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)",
    shapeClass,
    (selected || menuOpen) && "bg-active",
  );
}

function addTabsMenuLabel(count: number, other: boolean): string {
  if (other) {
    return count > 1 ? "Add tabs to other panel" : "Add tab to other panel";
  }
  return count > 1 ? "Add tabs" : "Add tab";
}

function FileRow({
  item,
  index,
  selected,
  selectedOpenableIds,
  onSelect,
  onOpen,
  onOpenInBackground,
  onOpenInOtherPane,
}: {
  item: CaseInputItem;
  index: number;
  selected: boolean;
  selectedOpenableIds: readonly string[];
  onSelect: (id: string, click: InputListClick) => void;
  onOpen: (id: string) => void;
  onOpenInBackground: (ids: readonly string[]) => void;
  onOpenInOtherPane?: (ids: readonly string[]) => void;
}) {
  const openable = canOpenInput(item.file.name, item.file.type);
  const [menuOpen, setMenuOpen] = useState(false);
  const shape = useShape();
  const buttonRef = useRowHover<HTMLButtonElement>(
    openable ? index : undefined,
  );
  const rowRef = useRowHover<HTMLDivElement>(openable ? undefined : index);
  const label = (
    <span className="flex min-w-0 flex-1 flex-col items-start">
      <span className="w-full truncate text-body text-foreground">
        {item.file.name}
      </span>
      <span className="text-caption text-muted-foreground">
        {familyLabel(item.family)} · {formatSize(item.file.size)}
      </span>
    </span>
  );
  const activate = (event: {
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }) => {
    const click = clickFromPointer(event);
    onSelect(item.id, click);
    if (openable && !click.additive && !click.range) onOpen(item.id);
  };
  const menuIds =
    selected && selectedOpenableIds.includes(item.id)
      ? selectedOpenableIds
      : openable
        ? [item.id]
        : [];
  if (openable) {
    return (
      <ContextMenu onOpenChange={setMenuOpen}>
        <ContextMenuTrigger className="block w-full">
          <button
            aria-label={`Open ${item.file.name}`}
            aria-selected={selected}
            className={rowSurfaceClass(shape.item, selected, menuOpen)}
            onClick={activate}
            ref={buttonRef}
            onContextMenu={() => {
              if (!selected) {
                onSelect(item.id, { additive: false, range: false });
              }
            }}
            type="button"
          >
            {label}
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-44">
          <ContextMenuItem onClick={() => onOpenInBackground(menuIds)}>
            {addTabsMenuLabel(menuIds.length, false)}
          </ContextMenuItem>
          {onOpenInOtherPane ? (
            <ContextMenuItem onClick={() => onOpenInOtherPane(menuIds)}>
              {addTabsMenuLabel(menuIds.length, true)}
            </ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
    );
  }
  return (
    <div
      className={cn(
        "relative flex w-full items-center gap-2 pr-1.5",
        shape.item,
        selected && "bg-active",
      )}
      ref={rowRef}
    >
      <button
        aria-label={`Select ${item.file.name}`}
        aria-selected={selected}
        className={cn(rowSurfaceClass(shape.item, false), "flex-1 pr-0")}
        onClick={activate}
        type="button"
      >
        {label}
      </button>
      <Button asChild size="icon-compact" variant="ghost">
        <a
          aria-label={`Download ${item.file.name}`}
          download={item.file.name}
          href={item.url}
        >
          <DownloadIcon aria-hidden="true" />
        </a>
      </Button>
    </div>
  );
}

function ArchiveRow({
  item,
  index,
  members,
  selectedIds,
  selectedOpenableIds,
  onSelect,
  onOpen,
  onOpenInBackground,
  onOpenInOtherPane,
}: {
  item: CaseInputItem;
  index: number;
  members: readonly CaseInputItem[];
  selectedIds: ReadonlySet<string>;
  selectedOpenableIds: readonly string[];
  onSelect: (id: string, click: InputListClick) => void;
  onOpen: (id: string) => void;
  onOpenInBackground: (ids: readonly string[]) => void;
  onOpenInOtherPane?: (ids: readonly string[]) => void;
}) {
  const selected = selectedIds.has(item.id);
  const shape = useShape();
  const triggerRef = useRowHover<HTMLButtonElement>(index);
  return (
    <li>
      <Collapsible className="flex flex-col" defaultOpen>
        <CollapsibleTrigger
          aria-label={`Toggle ${item.file.name}`}
          aria-selected={selected}
          className={cn(rowSurfaceClass(shape.item, selected), "group gap-2")}
          ref={triggerRef}
          onPointerDown={(event) => {
            const click = clickFromPointer(event);
            if (!click.additive && !click.range) return;
            event.preventDefault();
            onSelect(item.id, click);
          }}
          onClick={(event) => {
            const click = clickFromPointer(event);
            if (click.additive || click.range) {
              event.preventDefault();
              return;
            }
            onSelect(item.id, click);
          }}
        >
          <span className="flex min-w-0 flex-1 flex-col items-start">
            <span className="w-full truncate text-body text-foreground">
              {item.file.name}
            </span>
            <span className="text-caption text-muted-foreground">
              {familyLabel(item.family)}
              {members.length > 0
                ? ` · ${members.length} ${members.length === 1 ? "file" : "files"}`
                : ` · ${formatSize(item.file.size)}`}
            </span>
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 -rotate-90 text-muted-foreground transition-transform group-data-open:rotate-0 group-data-panel-open:rotate-0"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="flex flex-col gap-1 pt-1">
            {members.map((child, offset) => (
              <li key={child.id}>
                <FileRow
                  index={index + 1 + offset}
                  item={child}
                  onOpen={onOpen}
                  onOpenInBackground={onOpenInBackground}
                  onOpenInOtherPane={onOpenInOtherPane}
                  onSelect={onSelect}
                  selected={selectedIds.has(child.id)}
                  selectedOpenableIds={selectedOpenableIds}
                />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function FileRowList({ children }: { children: ReactNode }) {
  const containerRef = useRef<HTMLUListElement>(null);
  const hover = useFluidHover(containerRef);
  const shape = useShape();
  return (
    <RowHoverContext.Provider value={hover.registerItem}>
      <ul
        className="relative flex select-none flex-col gap-1 px-2 pb-2"
        onMouseEnter={hover.handlers.onMouseEnter}
        onMouseLeave={hover.handlers.onMouseLeave}
        onMouseMove={hover.handlers.onMouseMove}
        ref={containerRef}
      >
        <FluidHoverHighlight hover={hover} className={shape.bg} />
        {children}
      </ul>
    </RowHoverContext.Provider>
  );
}

export function CaseInputList() {
  const {
    query,
    setQuery,
    familyFilter,
    visibleRows,
    items,
    itemsReady,
    selectedIds,
    selectItem,
    caseFiles,
    openCaseFile,
    openItem,
    openItemInBackground,
    openItemInOtherPane,
  } = useCaseInput();
  const visibleCaseFiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (caseFiles?.files ?? []).filter((file) => {
      const family = familyOf(file.name, file.contentType);
      if (familyFilter.length > 0 && !familyFilter.includes(family))
        return false;
      return (
        !needle ||
        [file.name, familyLabel(family)].some((value) =>
          value.toLowerCase().includes(needle),
        )
      );
    });
  }, [caseFiles, familyFilter, query]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedOpenableIds = useMemo(
    () =>
      selectedIds.filter((id) => {
        const item = items.find((entry) => entry.id === id);
        return item != null && canOpenInput(item.file.name, item.file.type);
      }),
    [items, selectedIds],
  );
  const listRef = useRef<HTMLDivElement>(null);
  // Hover slots run through archives and their members in display order.
  const rowIndexes = useMemo(() => {
    let next = 0;
    return visibleRows.map(({ children }) => {
      const index = next;
      next += 1 + (children?.length ?? 0);
      return index;
    });
  }, [visibleRows]);
  useLayoutEffect(() => {
    const viewport = listRef.current?.querySelector<HTMLElement>(
      "[data-slot=scroll-area-viewport]",
    );
    if (viewport) viewport.scrollTop = 0;
  }, [familyFilter, query]);

  return (
    <>
      <EmptyPresence mode="wait">
        {itemsReady &&
        visibleRows.length === 0 &&
        visibleCaseFiles.length === 0 ? (
          <Empty
            key={query.trim() === "" ? "input-empty" : "input-no-results"}
            className="pointer-events-none absolute inset-0 z-[1] border-0 p-0"
          >
            <EmptyHeader className="pointer-events-auto group">
              <EmptyMedia variant="graphic">
                {query.trim() === "" ? <InputTabArt /> : <NoResultsArt />}
              </EmptyMedia>
              {query.trim() === "" ? (
                <>
                  <EmptyTitle>No input files</EmptyTitle>
                  <EmptyDescription>
                    Files and text sent when this case started appear here.
                  </EmptyDescription>
                </>
              ) : (
                <>
                  <EmptyTitle>No matching files</EmptyTitle>
                  <EmptyDescription>
                    No input files match your search.
                  </EmptyDescription>
                </>
              )}
            </EmptyHeader>
            {query.trim() === "" ? null : (
              <EmptyContent className="pointer-events-auto">
                <Button
                  onClick={() => setQuery("")}
                  size="sm"
                  variant="secondary"
                >
                  Clear search
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : null}
      </EmptyPresence>
      <ScrollArea
        ref={listRef}
        className="min-h-0 h-full"
        viewportClassName="scroll-fade"
      >
        {visibleCaseFiles.length > 0 ? (
          <ul className="flex flex-col px-2">
            {visibleCaseFiles.map((file) => (
              <CaseFileListRow
                file={file}
                key={file.id}
                onOpen={openCaseFile}
              />
            ))}
          </ul>
        ) : null}
        {visibleRows.length === 0 ? null : (
          <ShapeProvider defaultShape="rounded">
            <FileRowList>
              {visibleRows.map(({ item, children }, rowIndex) => {
                const index = rowIndexes[rowIndex] ?? 0;
                if (children) {
                  return (
                    <ArchiveRow
                      index={index}
                      item={item}
                      key={item.id}
                      members={children}
                      onOpen={openItem}
                      onOpenInBackground={openItemInBackground}
                      onOpenInOtherPane={openItemInOtherPane}
                      onSelect={selectItem}
                      selectedIds={selectedIdSet}
                      selectedOpenableIds={selectedOpenableIds}
                    />
                  );
                }
                return (
                  <li key={item.id}>
                    <FileRow
                      index={index}
                      item={item}
                      onOpen={openItem}
                      onOpenInBackground={openItemInBackground}
                      onOpenInOtherPane={openItemInOtherPane}
                      onSelect={selectItem}
                      selected={selectedIdSet.has(item.id)}
                      selectedOpenableIds={selectedOpenableIds}
                    />
                  </li>
                );
              })}
            </FileRowList>
          </ShapeProvider>
        )}
      </ScrollArea>
    </>
  );
}
export function CaseInputFilePane({
  id,
  idPrefix,
}: {
  readonly id: string;
  readonly idPrefix: string;
}) {
  const { items } = useCaseInput();
  const item = items.find((entry) => entry.id === id);
  if (!item || !canOpenInput(item.file.name, item.file.type)) return null;

  return (
    <div
      aria-labelledby={`${idPrefix}-tab-${item.id}`}
      className="flex min-h-0 flex-1 flex-col bg-surface-2 outline-none"
      id={`${idPrefix}-panel-${item.id}`}
      role="tabpanel"
    >
      <CaseInputViewer item={item} />
    </div>
  );
}
