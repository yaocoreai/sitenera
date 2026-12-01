export const pageSwitchBatchSize = 12;

export type PageSwitchListItem = {
  id: string;
  title: string;
  path: string;
  remark: string | null;
};

export function normalizedPageSearch(value: string) {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

export function orderPagesForNavigation<T extends { id: string; createdAt: string; sortOrder: number }>(pages: readonly T[]) {
  return [...pages].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt) || right.sortOrder - left.sortOrder || left.id.localeCompare(right.id),
  );
}

export function pageNavigationTargets<T extends { id: string }>(pages: readonly T[], selectedPageId: string | null) {
  const index = pages.findIndex((page) => page.id === selectedPageId);
  return {
    firstPage: index > 0 ? pages[0] : undefined,
    previousPage: index > 0 ? pages[index - 1] : undefined,
    nextPage: index >= 0 ? pages[index + 1] : undefined,
  };
}

export function orderedPageSwitchPages<T extends PageSwitchListItem>(pages: readonly T[], query: string, selectedPageId: string | null) {
  const normalized = normalizedPageSearch(query);
  return pages.filter((page) => {
    if (!normalized) return true;
    return normalizedPageSearch(page.title).includes(normalized)
      || normalizedPageSearch(page.path).includes(normalized)
      || normalizedPageSearch(page.remark ?? "").includes(normalized)
      || normalizedPageSearch(page.id).includes(normalized);
  }).sort((left, right) => Number(right.id === selectedPageId) - Number(left.id === selectedPageId));
}

export function pageSwitchOwnedPages<T>(input: {
  moduleId?: string;
  ownerId: string | null;
  loading: boolean;
  error?: string;
  pages: readonly T[];
  reload: boolean;
}) {
  if (!input.moduleId || input.reload || input.loading || input.error || input.ownerId !== input.moduleId) return undefined;
  return input.pages;
}

export function visiblePageSwitchPages<T>(pages: readonly T[], visibleCount: number) {
  return pages.slice(0, Math.max(0, visibleCount));
}

export function pageSwitchBatches<T>(pages: readonly T[], batchSize: number) {
  const batches: T[][] = [];
  const size = Math.max(1, batchSize);
  for (let index = 0; index < pages.length; index += size) batches.push(pages.slice(index, index + size));
  return batches;
}
