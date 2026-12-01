import type { PagePayload } from "@platform/theme/payload.ts";
import { queryPublicEntries } from "@platform/theme/call.ts";
import { asRecord, readString } from "@platform/theme/refs.ts";

export type CmsEntryFilter = {
  field: string;
  operator: string;
  value: unknown;
};

export type CmsEntryQuery = {
  moduleId: string;
  locale?: string;
  list?: string;
  keyword?: string;
  filters?: readonly CmsEntryFilter[];
  sort?: { field: string; direction: "asc" | "desc"; createdAtDirection?: "asc" | "desc" };
  page?: number;
  pageSize?: number;
  requireActive?: boolean;
  fieldKeys?: readonly string[];
  includeModuleFields?: boolean;
  plainDocuments?: boolean;
  referenceScope?: "all" | "assets";
  includeTotal?: boolean;
  parentBranchIds?: readonly string[];
  categoryList?: { listKey: string; categoryEntryId: string };
  categoryBranch?: {
    rootEntryId?: string;
    rootEntryIds?: readonly string[];
    referenceFieldKey?: string;
  };
};

export function queryCmsEntries(locals: unknown, query: CmsEntryQuery, payload: PagePayload) {
  const body = cmsEntryQueryBody(query);
  const list = payload.childList;
  if (list && query.list === payload.entry.id && query.moduleId === list.moduleId) {
    const size = body.pageSize;
    const start = (body.page - 1) * size;
    const listIds = list.ids.slice(start, start + size);
    const total = query.includeTotal === false ? 0 : list.ids.length;
    if (!listIds.length && !query.includeModuleFields) return Promise.resolve({ items: [], total });
    if (!listIds.length) return queryPublicEntries(locals, body, payload).then(result => ({ ...result, items: [], total }));
    return queryPublicEntries(locals, { ...body, listIds }, payload).then(result => ({ ...result, total }));
  }
  return queryPublicEntries(locals, body, payload);
}

export function cmsEntryQueryBody(query: CmsEntryQuery) {
  return {
    moduleId: query.moduleId,
    ...(query.locale ? { locale: query.locale } : {}),
    ...(query.list ? { list: query.list } : {}),
    ...(query.keyword ? { keyword: query.keyword } : {}),
    ...(query.filters?.length ? { filters: query.filters } : {}),
    ...(query.sort ? { sort: query.sort } : {}),
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 20,
    ...(query.requireActive === undefined ? {} : { requireActive: query.requireActive }),
    ...(query.fieldKeys ? { fieldKeys: query.fieldKeys } : {}),
    ...(query.includeModuleFields ? { includeModuleFields: true } : {}),
    ...(query.plainDocuments ? { plainDocuments: true } : {}),
    ...(query.referenceScope ? { referenceScope: query.referenceScope } : {}),
    ...(query.includeTotal === undefined ? {} : { includeTotal: query.includeTotal }),
    ...(query.parentBranchIds ? { parentBranchIds: query.parentBranchIds } : {}),
    ...(query.categoryBranch ? { categoryBranch: query.categoryBranch } : {}),
    ...(query.categoryList ? { categoryList: query.categoryList } : {}),
  };
}

export async function readCmsEntryPages(
  locals: unknown,
  query: CmsEntryQuery,
  payload: PagePayload,
  maxPages: number,
  options?: {
    until?: (item: unknown) => boolean;
    read?: typeof queryCmsEntries;
  },
) {
  const read = options?.read ?? queryCmsEntries;
  const pageSize = query.pageSize ?? 20;
  const items: unknown[] = [];
  const pages = Math.max(1, Math.trunc(maxPages));
  for (let page = 1; page <= pages; page += 1) {
    const result = await read(locals, { ...query, page, pageSize }, payload);
    items.push(...result.items);
    if (result.items.length < pageSize) break;
    if (result.total > 0 && items.length >= result.total) break;
    if (options?.until && result.items.some(options.until)) break;
  }
  return items;
}

export async function readCmsEntryAncestors(
  locals: unknown,
  query: Omit<CmsEntryQuery, "filters" | "page" | "pageSize">,
  payload: PagePayload,
  startParentId: string,
  options: {
    maxIncluded: number;
    include?: (row: unknown) => boolean;
    read?: typeof queryCmsEntries;
  },
) {
  const read = options.read ?? queryCmsEntries;
  const included: unknown[] = [];
  const seen = new Set<string>();
  const limit = Math.trunc(options.maxIncluded);
  let parentId = startParentId;
  while (parentId && !seen.has(parentId) && included.length < limit) {
    seen.add(parentId);
    const result = await read(locals, {
      ...query,
      filters: [{ field: "id", operator: "eq", value: parentId }],
      page: 1,
      pageSize: 1,
    }, payload);
    const row = asRecord(result.items[0]);
    if (!row) break;
    if (options.include?.(row) ?? true) included.push(row);
    parentId = readString(row.parentEntryId);
  }
  return included;
}
