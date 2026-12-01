import type { Cache, Database } from "@platform/capability/contracts.ts";
import { readQueryMemo, type QueryMemo } from "@platform/service/query-memo.ts";
import { readKnownEntryRecords, type CachedEntry } from "../page/record-cache.ts";
import type { EntityLayout } from "./entity-layout.ts";
import { readListIds, type ListScope } from "./list-cache.ts";

const requestEntries = new WeakMap<QueryMemo, Map<string, Promise<CachedEntry | null>>>();

async function pageRecords(database: Database, cache: Cache | undefined, moduleId: string, layout: EntityLayout, ids: readonly string[]) {
  const load = (keys: readonly string[]) => readKnownEntryRecords(database, cache, keys.map(entryId => ({entryId, moduleId, layout})), { requireListFields: true });
  const request = readQueryMemo();
  if (!request || !cache) return load(ids);
  let pending = requestEntries.get(request);
  if (!pending) requestEntries.set(request, pending = new Map());
  const token = (id: string) => moduleId + "/" + id;
  const missing = ids.filter(id => !pending.has(token(id)));
  if (missing.length) {
    const batch = load(missing);
    for (const id of missing) pending.set(token(id), batch.then(records => records.get(id) ?? null));
  }
  return new Map(await Promise.all(ids.map(async id => [id, await pending.get(token(id)) ?? null] as const)));
}

export async function readListPage(database: Database, cache: Cache, scope: ListScope,
  module: Parameters<typeof readListIds>[3] & { pending_entries: number }, layout: EntityLayout, page: number, pageSize: number, includeTotal: boolean) {
  const ids = await readListIds(database, cache, scope, module);
  const slice = ids.slice((page - 1) * pageSize, page * pageSize);
  const result = await hydrateListSlice(database, module.pending_entries ? undefined : cache, scope, layout, slice);
  return { ...result, page, pageSize, total: includeTotal ? ids.length : 0, hasMore: page * pageSize < ids.length };
}

export async function hydrateListSlice(database: Database, cache: Cache | undefined, scope: ListScope, layout: EntityLayout, slice: string[]) {
  const records = await pageRecords(database, cache, scope.moduleId, layout, slice);
  const source = new Map<string, Record<string, unknown>>();
  const rows = slice.flatMap(id => {
    const record = records.get(id);
    if (!record || record.moduleId !== scope.moduleId || record.status !== "active" || (scope.parentId && record.parentEntryId !== scope.parentId)) return [];
    source.set(id, record.fields);
    return [{ id, status: record.status, parent_entry_id: record.parentEntryId, page_id: record.pageId,
      remark: record.remark, sort_order: record.sortOrder, created_at: record.createdAt, revision: record.revision,
      translation_generation: 1, translation_applied: record.sourceReady ? 1 : 0 }];
  });
  return { rows, source };
}
