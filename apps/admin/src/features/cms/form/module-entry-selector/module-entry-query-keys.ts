import type { QueryFilters } from "@tanstack/react-query";
import type { CmsCategoryListScope } from "@admin/api/modules/cms-entry";

export const moduleEntryOptionsKey = (moduleId: string) => ["cms-module-entry-options", moduleId] as const;

export const moduleEntryTreeBranchKey = (moduleId: string, parentEntryId: string | null) =>
  [...moduleEntryOptionsKey(moduleId), "tree", parentEntryId] as const;

export const moduleEntryTableKey = (moduleId: string, categoryList?: CmsCategoryListScope) =>
  [...moduleEntryOptionsKey(moduleId), "table", categoryList?.listKey ?? null, categoryList?.categoryEntryId ?? null] as const;

export function moduleEntryOptionsRefreshFilter(moduleId: string, reorderedParent?: string | null): QueryFilters {
  const queryKey = moduleEntryOptionsKey(moduleId);
  if (reorderedParent === undefined) return { queryKey };
  return {
    queryKey,
    predicate: ({ queryKey: [, , view, parent] }) => view === "table" || (view === "tree" && parent === reorderedParent),
  };
}
