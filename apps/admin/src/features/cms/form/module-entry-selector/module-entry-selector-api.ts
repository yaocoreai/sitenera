import { cmsEntryApi, type CmsCategoryListScope } from "@admin/api/modules/cms-entry";
import type { CmsRecordStatus } from "../../contract/record-status.ts";
import type { ModuleEntryOption, ModuleEntryOptionFilter, ModuleEntryOptionOrder, ModuleEntryOptionResult, ModuleEntryOptionSchema } from "./types";
import { msg } from "@admin/common/i18n";

export function getModuleEntryOptionSchema(moduleId: string) {
  return cmsEntryApi.schema({ moduleId }) satisfies Promise<ModuleEntryOptionSchema>;
}

export async function queryModuleEntryOptions(input: {
  moduleId: string;
  locale?: string;
  keyword?: string;
  filters?: ModuleEntryOptionFilter[];
  orderBy?: ModuleEntryOptionOrder[];
  page?: number;
  pageSize?: number;
  status?: CmsRecordStatus;
  routePath?: string;
  templateKey?: string;
  requirePage?: boolean;
  categoryList?: CmsCategoryListScope;
  entryIds?: string[];
  includeHasChildren?: boolean;
  includeTotal?: boolean;
}): Promise<ModuleEntryOptionResult> {
  const entryIds = input.entryIds ?? [];
  if (entryIds.length > 64) {
    const pages = await Promise.all(
      chunk(entryIds, 64).map((ids) =>
        queryModuleEntryOptions({
          ...input,
          entryIds: ids,
          page: 1,
          pageSize: ids.length,
        }),
      ),
    );
    const items = pages.flatMap((page) => [...page.items]);
    return { items, total: items.length, page: 1, pageSize: Math.max(items.length, 1) };
  }
  const filters = [...(input.filters ?? [])];
  if (input.status) filters.push({ field: "status", operator: "eq", value: input.status });
  if (entryIds.length) filters.push({ field: "id", operator: "in", value: [...entryIds] });
  if (filters.length > 10) {
    throw new Error(msg("An entry query accepts at most 10 filters."));
  }
  const keyword = input.keyword?.trim().slice(0, 200);
  const order = input.orderBy?.[0];
  const secondary = input.orderBy?.[1];
  const pageSize = input.pageSize === undefined
    ? undefined
    : Math.min(100, Math.max(1, Math.trunc(input.pageSize)));
  return cmsEntryApi.query({
    moduleId: input.moduleId,
    ...(input.requirePage ? { requirePage: true } : {}),
    ...(input.categoryList ? { categoryList: input.categoryList } : {}),
    plainDocuments: true,
    ...(input.includeHasChildren ? { includeHasChildren: true } : {}),
    ...(input.includeTotal === false ? { includeTotal: false } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
    ...(keyword ? { keyword } : {}),
    ...(filters.length ? { filters } : {}),
    ...(order ? {
      sort: {
        field: order.field,
        direction: order.direction,
        ...(secondary?.field === "createdAt" ? { createdAtDirection: secondary.direction } : {}),
        ...(secondary?.field === "sortOrder" ? { sortOrderDirection: secondary.direction } : {}),
      },
    } : {}),
    ...(input.page !== undefined ? { page: input.page } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
  });
}

function chunk<T>(values: readonly T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

export async function queryModuleEntryAncestorPaths(
  moduleId: string,
  parentIds: readonly string[],
) {
  const ancestors = new Map<string, ModuleEntryOption>();
  const visited = new Set<string>();
  let ids = [...parentIds];
  while (ids.length) {
    ids.forEach((id) => visited.add(id));
    const result = await queryModuleEntryOptions({ moduleId, entryIds: ids, pageSize: ids.length });
    for (const item of result.items) ancestors.set(item.id, item);
    ids = [...new Set(result.items.flatMap((item) => item.parentEntryId && !visited.has(item.parentEntryId)
      ? [item.parentEntryId] : []))];
  }
  return new Map(parentIds.map((id) => {
    const titles: string[] = [];
    const path = new Set<string>();
    let current = ancestors.get(id);
    while (current && !path.has(current.id)) {
      path.add(current.id);
      titles.push(current.presentation.title);
      current = current.parentEntryId ? ancestors.get(current.parentEntryId) : undefined;
    }
    return [id, titles.reverse().join(" / ")] as const;
  }));
}
