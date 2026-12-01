import { useEffect, useRef, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { ExpandedState, OnChangeFn } from "@tanstack/react-table";
import type { CmsRecordStatus } from "../../contract/record-status.ts";
import { queryModuleEntryOptions } from "./module-entry-selector-api";
import { moduleEntryTreeBranchKey } from "./module-entry-query-keys";
import type { ModuleEntryOption, ModuleEntryOptionResult } from "./types";

const pageSize = 20;
type Parent = string | null;
type CreatedAtDirection = "asc" | "desc";

function createTreeState(key: string) {
  return {
    key,
    inFlight: new Map<Parent, Promise<void>>(),
    branchPages: new Map<Parent, number>([[null, 1]]),
    pending: new Set<Parent>(),
    errors: new Set<Parent>(),
    expanded: {} as ExpandedState,
    previewStarted: false,
  };
}

function branchPage(moduleId: string, status: CmsRecordStatus | "all", createdAtDirection: CreatedAtDirection, requirePage: boolean, parent: Parent, page: number) {
  return {
    queryKey: [...moduleEntryTreeBranchKey(moduleId, parent), status, createdAtDirection, requirePage, page],
    queryFn: () => queryModuleEntryOptions({
      moduleId,
      filters: [{ field: "parentEntryId", operator: "eq", value: parent }],
      orderBy: [{ field: "sortOrder", direction: "desc" }, { field: "createdAt", direction: createdAtDirection }],
      status: status === "all" ? undefined : status,
      requirePage,
      includeHasChildren: true,
      includeTotal: false,
      page,
      pageSize,
    }),
    staleTime: 30_000,
  };
}

export function useModuleEntryTree(moduleId: string, status: CmsRecordStatus | "all", createdAtDirection: CreatedAtDirection, requirePage: boolean, enabled: boolean) {
  const client = useQueryClient();
  const treeKey = JSON.stringify([moduleId, status, createdAtDirection, requirePage]);
  const [state, setState] = useState(() => createTreeState(treeKey));
  const tree = state.key === treeKey ? state : createTreeState(treeKey);
  if (tree !== state) setState(tree);
  const updateState = (update: (current: typeof state) => typeof state) => {
    setState((current) => current.inFlight === tree.inFlight ? update(current) : current);
  };
  const { branchPages, pending, errors, expanded, inFlight, previewStarted } = tree;
  const [reorderedBranch, setReorderedBranch] = useState<{ parent: Parent; positions: ReadonlyMap<string, number> }>();
  const savingOrder = useRef(false);
  const requests = [...branchPages].flatMap(([parent, count]) =>
    Array.from({ length: count }, (_, index) => ({ parent, page: index + 1 })),
  );
  const queries = useQueries({
    queries: enabled ? requests.map(({ parent, page }) => branchPage(moduleId, status, createdAtDirection, requirePage, parent, page)) : [],
  });
  const branches = new Map<Parent, { items: ModuleEntryOption[]; last: ModuleEntryOptionResult }>();
  const shown = new Set<string>();
  for (const [index, { parent }] of requests.entries()) {
    const data = queries[index]?.data;
    if (!data) continue;
    const items = branches.get(parent)?.items ?? [];
    for (const item of data.items) {
      if (shown.has(item.id)) continue;
      shown.add(item.id);
      items.push(item);
    }
    branches.set(parent, { items, last: data });
  }
  if (reorderedBranch) {
    const { parent, positions } = reorderedBranch;
    branches.get(parent)?.items.sort((left, right) =>
      (positions.get(left.id) ?? positions.size) - (positions.get(right.id) ?? positions.size),
    );
  }
  const root = queries[0];
  const roots = branches.get(null)?.items ?? [];
  const previewId = roots.find((item) => item.hasChildren)?.id;
  const loadMore = (parent: Parent) => {
    const existing = inFlight.get(parent);
    if (existing) return existing;
    const page = (branchPages.get(parent) ?? 0) + 1;
    updateState((current) => ({ ...current, pending: new Set(current.pending).add(parent) }));
    const promise = client.fetchQuery(branchPage(moduleId, status, createdAtDirection, requirePage, parent, page)).then(() => {
      updateState((current) => {
        const errors = new Set(current.errors);
        errors.delete(parent);
        return { ...current, branchPages: new Map(current.branchPages).set(parent, page), errors };
      });
    }).catch((error: unknown) => {
      updateState((current) => ({ ...current, errors: new Set(current.errors).add(parent) }));
      throw error;
    }).finally(() => {
      inFlight.delete(parent);
      updateState((current) => {
        const pending = new Set(current.pending);
        pending.delete(parent);
        return { ...current, pending };
      });
    });
    inFlight.set(parent, promise);
    return promise;
  };
  const setExpanded: OnChangeFn<ExpandedState> = (update) => {
    updateState((current) => ({ ...current, expanded: typeof update === "function" ? update(current.expanded) : update }));
  };
  useEffect(() => {
    if (!enabled || !root?.data || previewStarted) return;
    updateState((current) => ({ ...current, previewStarted: true }));
    if (!previewId) return;
    setExpanded((current) => current === true ? current : { ...current, [previewId]: true });
    void loadMore(previewId).catch(() => {});
  }, [enabled, treeKey, previewId, previewStarted, Boolean(root?.data)]);

  async function reorder(parent: Parent, items: readonly ModuleEntryOption[], save: () => void | Promise<unknown>) {
    if (savingOrder.current) return;
    savingOrder.current = true;
    setReorderedBranch({ parent, positions: new Map(items.map((item, index) => [item.id, index])) });
    try {
      await save();
    } finally {
      savingOrder.current = false;
      setReorderedBranch(undefined);
    }
  }

  return {
    roots,
    reordering: reorderedBranch !== undefined,
    reorder,
    items: [...branches.values()].flatMap((branch) => branch.items),
    root,
    expanded,
    setExpanded,
    pending,
    errors,
    children: (id: string) => branches.get(id)?.items,
    hasMore: (parent: Parent) => {
      const last = branches.get(parent)?.last;
      return last?.hasMore ?? Boolean(last && last.items.length === last.pageSize);
    },
    loadMore,
  };
}
