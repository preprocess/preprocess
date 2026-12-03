import { createContext, useContext } from "react";

import type { CaseFile } from "./case-api";
import { canOpenInput, type CaseInputFamily } from "./case-input-kind";
import type {
  CaseFiles,
  CaseInputItem,
  InputListClick,
} from "./case-input-workspace";

export const INPUT_TAB = "input";

export type CaseFileTab = {
  readonly id: string;
  readonly name: string;
};

export function fileTabsFor(
  openIds: readonly string[],
  items: readonly CaseInputItem[],
): CaseFileTab[] {
  return openIds
    .map((id) => items.find((item) => item.id === id))
    .filter(
      (item): item is CaseInputItem =>
        item != null && canOpenInput(item.file.name, item.file.type),
    )
    .map((item) => ({ id: item.id, name: item.file.name }));
}

export function moveOpenTab(
  openIds: readonly string[],
  id: string,
  delta: number,
): string[] {
  const from = openIds.indexOf(id);
  if (from === -1 || delta === 0) return [...openIds];
  const to = from + delta;
  if (to < 0 || to >= openIds.length) return [...openIds];
  const next = [...openIds];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return [...openIds];
  next.splice(to, 0, moved);
  return next;
}

export type CaseInputContextValue = {
  readonly idPrefix: string;
  readonly items: CaseInputItem[];
  readonly openTabs: CaseInputItem[];
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly familyFilter: readonly CaseInputFamily[];
  readonly setFamilyFilter: (families: CaseInputFamily[]) => void;
  readonly availableFamilies: readonly CaseInputFamily[];
  readonly visibleRows: {
    item: CaseInputItem;
    children?: readonly CaseInputItem[];
  }[];
  readonly itemsReady: boolean;
  readonly selectedIds: readonly string[];
  readonly selectItem: (id: string, click: InputListClick) => void;
  readonly addFiles: (files: FileList | File[]) => void;
  readonly caseFiles?: CaseFiles;
  readonly openCaseFile?: (file: CaseFile) => Promise<void>;
  readonly openItem: (id: string) => void;
  readonly openItemInBackground: (ids: readonly string[]) => void;
  readonly openItemInOtherPane?: (ids: readonly string[]) => void;
};

export const CaseInputContext = createContext<CaseInputContextValue | null>(
  null,
);

export function useCaseInput() {
  const context = useContext(CaseInputContext);
  if (!context) {
    throw new Error("CaseInputPane must be used within CaseInputWorkspace");
  }
  return context;
}

export function useCaseFileTabs(openIds: readonly string[]): CaseFileTab[] {
  const { items } = useCaseInput();
  return fileTabsFor(openIds, items);
}
