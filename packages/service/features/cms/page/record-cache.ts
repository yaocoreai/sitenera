import { enqueueCacheKey } from "../../../common/cache/service.ts";
import { fromExpression, unionAll } from "@platform/database/clauses.ts";
import { maxCompoundSelectTerms } from "../../../common/database/limits.ts";
import { orm } from "@platform/database/builder.ts";
import { readCacheMany, writeRefCache, writeRefsInBatches } from "./ref-cache.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { CachedModule } from "../module/service.ts";
import { cmsConfigFrom, readSiteRecord } from "../site/document.ts";
import { entryStorageFromRow, type EntityLayout } from "../entry/entity-layout.ts";
import { readEntryFieldsByGroups, readEntryFieldsById, readEntryFieldsByIds, readEntryFieldsForPage, type EntryFieldRow } from "../entry/entity-lookup.ts";

export type PayloadRecordProgress = Readonly<{
  phase: "pages" | "locales" | "seo" | "entries" | "reconcile";
  index: number;
  total: number;
}>;
import { warmEntryLists } from "../entry/list-cache.ts";
import { entityTableExistsSql } from "../entry/entity-presence.ts";

export type CachedEntry = Readonly<{
  id: string;
  moduleId: string;
  pageId: string | null;
  parentEntryId: string | null;
  status: string;
  revision: number;
  remark?: string | null;
  sortOrder?: number;
  createdAt?: string;
  fields: Readonly<Record<string, unknown>>;
  sourceReady: boolean;
}>;

export type ReferenceEntryReads = Readonly<{
  entries: Map<string, CachedEntry | null>;
  routePaths: Map<string, string | null>;
}>;

export type CachedSeoPage = Readonly<{ noindex: boolean; contentJson: string | null }>;
export type CachedSeoLocale = Readonly<{
  title: string | null;
  description: string | null;
  keywords: string | null;
  imageJson: string | null;
  noindex: boolean;
}>;

type SeoLocaleRow = {
  title: string | null;
  description: string | null;
  keywords: string | null;
  image_json: string | null;
  noindex: number;
};

export type CachedPage = Readonly<{
  routePath: string;
  routeKey: string;
  routePrefix: string;
  templateKey: string;
  status: string;
  content: JsonValue | null;
}>;

export function entryCacheKey(entryId: string) { return `entry:${entryId}`; }
export function entryPageCacheKey(pageId: string) { return `entry-page:${pageId}`; }
export function pageCacheKey(pageId: string) { return `page:${pageId}`; }
export function pageLocaleCacheKey(pageId: string, locale: string) { return `page-locale:${pageId}:${locale.toLowerCase()}`; }
export function pageLocaleFillCacheKey(pageId: string, locale: string) { return pageLocaleCacheKey(pageId, locale) + ":read-fill"; }
export function seoPageCacheKey(pageId: string) { return `seo-page:${pageId}`; }
export function seoLocaleCacheKey(pageId: string, locale: string) { return `seo-locale:${pageId}:${locale.toLowerCase()}`; }
export function seoNoindexCacheKey(pageId: string) { return `seo-noindex:${pageId}`; }

async function readStored<T>(cache: Cache | undefined, key: string, prefetched?: string | null): Promise<T | null | undefined> {
  if (!cache) return undefined;
  const value = prefetched === undefined ? await cache.get(key) : prefetched;
  return parseStored<T>(value);
}

async function readStoredMany<T>(cache: Cache | undefined, keys: readonly string[]): Promise<readonly (T | null | undefined)[]> {
  if (!cache) return keys.map(() => undefined);
  const values = await readCacheMany(cache, keys);
  return values.map((value) => parseStored<T>(value));
}

function parseStored<T>(value: string | null): T | null | undefined {
  if (value === null) return undefined;
  try { return JSON.parse(value) as T | null; } catch { return undefined; }
}

async function store(cache: Cache | undefined, key: string, value: unknown) {
  if (cache) await cache.put(key, JSON.stringify(value));
}

async function pageOwnerModule(database: Database, pageId: string) {
  const db = orm(database);
  const row = await db
    .table("cms_pages")
    .select("module_id")
    .where("id", pageId)
    .first<{ module_id: string }>();
  return row?.module_id;
}

async function storeOwnedEntryPage(database: Database, cache: Cache | undefined, entry: CachedEntry) {
  if (!entry.pageId) return;
  const moduleId = await pageOwnerModule(database, entry.pageId);
  if (moduleId !== entry.moduleId) return;
  await store(cache, entryPageCacheKey(entry.pageId), entry);
}

async function clearLeftEntryPage(database: Database, cache: Cache | undefined, pageId: string, moduleId: string | undefined) {
  const owner = await pageOwnerModule(database, pageId);
  if (moduleId && owner && owner !== moduleId) return;
  await store(cache, entryPageCacheKey(pageId), null);
}

function snapshot(row: EntryFieldRow): CachedEntry {
  return {
    id: row.id,
    moduleId: row.module_id,
    pageId: row.page_id,
    parentEntryId: row.parent_entry_id,
    status: row.status,
    revision: Number(row.revision),
    remark: row.remark,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    fields: row.fields,
    sourceReady: row.sourceReady,
  };
}

async function layouts(database: Database) {
  const db = orm(database);
  const rows = await db
    .table("cms_modules")
    .selectRaw(`id, key, fixed_schema_json, ${entityTableExistsSql()} as entity_active`)
    .getResult<{
      id: string;
      key: string;
      fixed_schema_json: string;
      entity_active: number;
    }>();
  return rows.results.flatMap((row) => {
    const storage = entryStorageFromRow(row);
    return storage ? [{ moduleId: row.id, layout: storage.layout }] : [];
  });
}

export async function readPageRecord(database: Database, cache: Cache | undefined, pageId: string): Promise<CachedPage | null> {
  const stored = await readStored<CachedPage>(cache, pageCacheKey(pageId));
  if (stored !== undefined) return stored;
  return refreshPageRecord(database, cache, pageId);
}

export async function readPageRecords(database: Database, cache: Cache | undefined, pageIds: readonly string[]) {
  const ids = [...new Set(pageIds)];
  const stored = cache && !cache.readsKeysIndividually && ids.length > 1
    ? await readStoredMany<CachedPage>(cache, ids.map(pageCacheKey)).catch(() => undefined)
    : undefined;
  const pages = await Promise.all(ids.map((id, index) => {
    const page = stored?.[index];
    if (page !== undefined) return page;
    return stored ? refreshPageRecord(database, cache, id) : readPageRecord(database, cache, id);
  }));
  return new Map(ids.map((id, index) => [id, pages[index] ?? null]));
}

export async function rememberPageRecord(cache: Cache | undefined, pageId: string, page: CachedPage | null, prefetched?: string | null) {
  if (!cache) return;
  const key = pageCacheKey(pageId);
  const encoded = JSON.stringify(page);
  const stored = prefetched === undefined ? await cache.get(key) : prefetched;
  if (stored === encoded) return;
  await cache.put(key, encoded);
}

export async function refreshPageRecord(database: Database, cache: Cache | undefined, pageId: string): Promise<CachedPage | null> {
  const db = orm(database);
  const row = await db
    .table("cms_pages")
    .select("route_prefix", "route_key", "route_path", "template_key", "status", "content_json")
    .where("id", pageId)
    .first<{
      route_prefix: string;
      route_key: string;
      route_path: string;
      template_key: string;
      status: string;
      content_json: string;
    }>();
  const value = row
    ? {
      routePath: row.route_path,
      routeKey: row.route_key,
      routePrefix: row.route_prefix,
      templateKey: row.template_key,
      status: row.status,
      content: pageBody(row.content_json == null ? "{}" : row.content_json),
    } satisfies CachedPage
    : null;
  await rememberPageRecord(cache, pageId, value);
  return value;
}

export async function readModuleEntryRecords(database: Database, cache: Cache | undefined, module: CachedModule, entryIds: Iterable<string>) {
  const storage = entryStorageFromRow({ key: module.key, fixed_schema_json: module.fixedSchemaJson, entity_active: module.entityActive ? 1 : 0 });
  if (!storage) return new Map<string, CachedEntry | null>();
  const requests = [...new Set(entryIds)].map(entryId => ({ entryId, moduleId: module.id, layout: storage.layout }));
  return readKnownEntryRecords(database, cache, requests);
}

export async function readEntryPageRecord(database: Database, cache: Cache | undefined, layout: EntityLayout | undefined, moduleId: string, pageId: string, prefetched?: string | null): Promise<CachedEntry | null> {
  const stored = await readStored<CachedEntry>(cache, entryPageCacheKey(pageId), prefetched);
  if (stored !== undefined && (stored === null || (stored.moduleId === moduleId && stored.createdAt !== undefined))) return stored;
  if (!layout) return null;
  const row = await readEntryFieldsForPage(database, layout, moduleId, pageId);
  const value = row ? snapshot(row) : null;
  await Promise.all([
    store(cache, entryPageCacheKey(pageId), value),
    value && store(cache, entryCacheKey(value.id), value),
  ]);
  return value;
}

type EntryReadGroup = { layout: EntityLayout; rows: Map<string, EntryFieldRow> };

async function* supersededEntries(database: Database, groups: readonly EntryReadGroup[]) {
  const batches = groups.flatMap(({ layout, rows }) => {
    const entries = [...rows.values()];
    const batches = [];
    for (let offset = 0; offset < entries.length; offset += 100) {
      batches.push({ table: layout.table, entries: entries.slice(offset, offset + 100) });
    }
    return batches;
  });
  for (let offset = 0; offset < batches.length; offset += maxCompoundSelectTerms) {
    const batch = batches.slice(offset, offset + maxCompoundSelectTerms);
    const latest = await unionAll(batch.map(({ table, entries }, source) => orm(database)
      .table(fromExpression(quoteIdent(table)))
      .selectRaw(`id,revision,translation_generation=translation_applied as ready,${source} as source`)
      .whereRaw("id in (select value from json_each(?))", JSON.stringify(entries.map(row => row.id)))))
      .statement()
      .all<{ id: string; revision: number; ready: number; source: number }>();
    const versions = new Map(latest.results.map(row => [`${row.source}:${row.id}`, row]));
    for (const [source, { entries }] of batch.entries()) for (const row of entries) {
      const version = versions.get(`${source}:${row.id}`);
      if (version && Number(version.revision) === row.revision && Boolean(version.ready) === row.sourceReady) continue;
      yield row;
    }
  }
}

async function discardSupersededEntries(database: Database, cache: Cache, groups: readonly EntryReadGroup[]) {
  for await (const row of supersededEntries(database, groups)) {
    await cache.delete(entryCacheKey(row.id));
    if (row.page_id) await cache.delete(entryPageCacheKey(row.page_id));
  }
}

export function createEntryRefill(database: Database, cache?: Cache) {
  if (!cache?.compareAndSwap) return undefined;
  const swap = cache.compareAndSwap.bind(cache);
  const entries = new Map<string, { layout: EntityLayout; row: EntryFieldRow; value: CachedEntry; expected: string | null }>();
  return {
    get: (id: string) => entries.get(id)?.value,
    stage(layout: EntityLayout, row: EntryFieldRow, value: CachedEntry, expected: string | null) {
      const previous = entries.get(row.id);
      entries.set(row.id, { layout, row, value, expected: previous ? previous.expected : expected });
    },
    async publish() {
      if (!entries.size) return;
      const pending = [...entries.values()];
      const changes = pending.map(({ row, value, expected }) => [entryCacheKey(row.id), expected, JSON.stringify(value)] as const);
      const applied = await swap(changes);
      const groups = new Map<string, EntryReadGroup>();
      const inserted = new Map<string, string>();
      for (const [index, { row, layout }] of pending.entries()) {
        if (!applied[index]) continue;
        const group = groups.get(layout.table) ?? { layout, rows: new Map<string, EntryFieldRow>() };
        group.rows.set(row.id, row);
        groups.set(layout.table, group);
        inserted.set(row.id, changes[index]![2]);
      }
      const stale = [];
      for await (const row of supersededEntries(database, [...groups.values()])) {
        stale.push([entryCacheKey(row.id), inserted.get(row.id)!, null] as const);
      }
      if (stale.length) await swap(stale);
    },
  };
}

export async function readKnownEntryRecords(
  database: Database,
  cache: Cache | undefined,
  requests: readonly { entryId: string; moduleId: string; layout: EntityLayout }[],
  options: {
    requireListFields?: boolean;
    refill?: ReturnType<typeof createEntryRefill>;
    routePaths?: Map<string, string | null>;
    referenceReads?: ReferenceEntryReads;
  } = {},
): Promise<Map<string, CachedEntry | null>> {
  const { requireListFields, refill, routePaths, referenceReads } = options;
  const result = new Map<string, CachedEntry | null>();
  const pending: { entryId: string; moduleId: string; layout: EntityLayout }[] = [];
  const entryIds = [...new Set(requests.map((request) => request.entryId))].filter(id => !refill?.get(id));
  const storedEntries = cache ? await readCacheMany(cache, entryIds.map(entryCacheKey)) : [];
  const cached = new Map(entryIds.map((id, index) => [id, storedEntries[index] ?? null]));
  const seen = new Set<string>();
  for (const request of requests) {
    const token = `${request.moduleId}\0${request.entryId}`;
    if (seen.has(token)) continue;
    seen.add(token);
    const remembered = referenceReads?.entries.get(token);
    const stored = remembered !== undefined ? remembered : refill?.get(request.entryId) ?? parseStored<CachedEntry>(cached.get(request.entryId) ?? null);
    if (stored !== undefined && (stored === null || stored.moduleId === request.moduleId) && (!requireListFields || (stored?.createdAt !== undefined && stored.sortOrder !== undefined && stored.remark !== undefined))) {
      result.set(request.entryId, stored);
      if (routePaths && stored?.pageId) {
        const path = referenceReads?.routePaths.get(stored.pageId);
        if (path !== undefined) routePaths.set(stored.pageId, path);
      }
    } else pending.push(request);
  }
  const groups = new Map<string, { layout: EntityLayout; moduleId: string; ids: string[] }>();
  for (const request of pending) {
    const group = groups.get(request.layout.table) ?? { layout: request.layout, moduleId: request.moduleId, ids: [] };
    group.ids.push(request.entryId);
    groups.set(request.layout.table, group);
  }
  const ordered = [...groups.values()];
  for (let offset = 0; offset < ordered.length; offset += maxCompoundSelectTerms) {
    const loaded = await readEntryFieldsByGroups(database, ordered.slice(offset, offset + maxCompoundSelectTerms), !!routePaths);
    const records: (readonly [string, CachedEntry])[] = [];
    for (const { layout, rows } of loaded) for (const row of rows.values()) {
      const stored = snapshot(row);
      result.set(stored.id, stored);
      if (stored.pageId && row.refRoutePath !== undefined) {
        routePaths?.set(stored.pageId, row.refRoutePath);
        referenceReads?.routePaths.set(stored.pageId, row.refRoutePath);
      }
      if (refill) refill.stage(layout, row, stored, cached.get(stored.id) ?? null);
      else if (cache) records.push([entryCacheKey(stored.id), stored]);
    }
    if (cache && !refill) {
      await writeRefCache(cache, records);
      await discardSupersededEntries(database, cache, loaded);
    }
  }
  for (const request of pending) {
    if (!result.has(request.entryId)) result.set(request.entryId, null);
    if (referenceReads) {
      const record = result.get(request.entryId);
      referenceReads.entries.set(`${request.moduleId}\0${request.entryId}`, record?.moduleId === request.moduleId ? record : null);
    }
  }
  return result;
}

export async function readEntryRecord(database: Database, cache: Cache | undefined, entryId: string): Promise<CachedEntry | null> {
  const stored = await readStored<CachedEntry>(cache, entryCacheKey(entryId));
  if (stored !== undefined) return stored;
  const row = await readEntryFieldsById(database, await layouts(database), entryId);
  const value = row ? snapshot(row) : null;
  if (value) await storeOwnedEntryPage(database, cache, value);
  await store(cache, entryCacheKey(entryId), value);
  return value;
}

export async function refreshEntryRecord(database: Database, cache: Cache | undefined, entryId: string, previousPageId?: string | null) {
  const cached = await readStored<CachedEntry>(cache, entryCacheKey(entryId));
  const previousPage = previousPageId ?? (cached && typeof cached === "object" ? cached.pageId : null);
  const row = await readEntryFieldsById(database, await layouts(database), entryId);
  const value = row ? snapshot(row) : null;
  if (value) await storeOwnedEntryPage(database, cache, value);
  if (previousPage && previousPage !== value?.pageId) await clearLeftEntryPage(database, cache, previousPage, value?.moduleId ?? (cached && typeof cached === "object" ? cached.moduleId : undefined));
  await store(cache, entryCacheKey(entryId), value);
}

export async function readPageLocaleRecord(database: Database, cache: Cache | undefined, pageId: string, locale: string, prefetched?: string | null): Promise<JsonValue | null> {
  if (!cache) return loadPageLocale(database, pageId, locale);
  const key = pageLocaleCacheKey(pageId, locale);
  const stored = await readStored<JsonValue>(cache, key, prefetched);
  if (stored !== undefined) return stored;
  return enqueueCacheKey(cache, key, async () => {
    const fillKey = pageLocaleFillCacheKey(pageId, locale);
    const [publishedValue, fillValue] = !cache.readsKeysIndividually
      ? await cache.getMany([key, fillKey]).catch(() => [])
      : [];
    const published = await readStored<JsonValue>(cache, key, publishedValue);
    if (published !== undefined) return published;
    const filled = await readStored<JsonValue>(cache, fillKey, fillValue);
    if (filled !== undefined) return filled;
    const value = await loadPageLocale(database, pageId, locale);
    await cache.put(fillKey, JSON.stringify(value), { expirationTtl: 60 });
    return value;
  });
}

async function loadPageLocale(database: Database, pageId: string, locale: string) {
  const row = await orm(database)
    .table("cms_page_locales")
    .where("published", 1)
    .select("content_json")
    .where("page_id", pageId)
    .where("locale", locale.toLowerCase())
    .first<{ content_json: string }>();
  return objectContent(row?.content_json);
}

export async function readPageLocaleRecords(database: Database, cache: Cache | undefined, pageIds: readonly string[], locale: string): Promise<Map<string, JsonValue>> {
  const found = new Map<string, JsonValue>();
  const pending: string[] = [];
  const normalized = locale.toLowerCase();
  const storedLocales = await readStoredMany<JsonValue>(cache, pageIds.map((id) => pageLocaleCacheKey(id, normalized)));
  const cached = new Map(pageIds.map((id, index) => [id, storedLocales[index]]));
  for (const [pageId, stored] of cached) {
    if (stored === undefined) pending.push(pageId);
    else if (stored) found.set(pageId, stored);
  }
  const fills = await readStoredMany<JsonValue>(cache, pending.map(pageId => pageLocaleFillCacheKey(pageId, normalized)));
  const missing = pending.filter((pageId, index) => {
    const value = fills[index];
    if (value === undefined) return true;
    if (value) found.set(pageId, value);
    return false;
  });
  const pageIdsPerQuery = 98;
  for (let index = 0; index < missing.length; index += pageIdsPerQuery) {
    const chunk = missing.slice(index, index + pageIdsPerQuery);
    const db = orm(database);
    const rows = await db
      .table("cms_page_locales")
      .where("published", 1)
      .select("page_id", "content_json")
      .where("locale", normalized)
      .whereIn("page_id", chunk)
      .getResult<{ page_id: string; content_json: string }>();
    const loaded = new Map(rows.results.map((row) => [row.page_id, objectContent(row.content_json)]));
    await writeRefsInBatches(chunk, async (pageId) => {
      const key = pageLocaleCacheKey(pageId, normalized);
      const loadedValue = loaded.get(pageId) ?? null;
      const value = cache ? await enqueueCacheKey(cache, key, async () => {
        const filled = await readStored<JsonValue>(cache, key);
        if (filled !== undefined) return filled;
        await cache.put(pageLocaleFillCacheKey(pageId, normalized), JSON.stringify(loadedValue), { expirationTtl: 60 });
        return loadedValue;
      }) : loadedValue;
      if (value) found.set(pageId, value);
    });
  }
  return found;
}

export async function refreshPageLocale(database: Database, cache: Cache | undefined, pageId: string, locale: string) {
  if (!cache) return;
  const key = pageLocaleCacheKey(pageId, locale);
  await enqueueCacheKey(cache, key, async () => {
    await store(cache, key, await loadPageLocale(database, pageId, locale));
  });
}

export async function refreshPageLocaleSet(database: Database, cache: Cache | undefined, pageId: string) {
  const db = orm(database);
  const rows = await db
    .table("cms_page_locales")
    .where("published", 1)
    .select("locale", "content_json")
    .where("page_id", pageId)
    .getResult<{ locale: string; content_json: string }>();
  const kept = new Set<string>();
  for (const row of rows.results) {
    const key = pageLocaleCacheKey(pageId, row.locale);
    kept.add(key);
    await store(cache, key, objectContent(row.content_json));
  }
  await nullDroppedLocaleKeys(database, cache, kept, (locale) => pageLocaleCacheKey(pageId, locale));
}

export async function readSeoPageRecord(database: Database, cache: Cache | undefined, pageId: string, prefetched?: string | null): Promise<CachedSeoPage | null> {
  const key = seoPageCacheKey(pageId);
  const stored = await readStored<CachedSeoPage>(cache, key, prefetched);
  if (stored !== undefined) return stored;
  const db = orm(database);
  const row = await db
    .table("cms_seo_pages")
    .select("noindex", "content_json")
    .where("page_id", pageId)
    .first<{ noindex: number; content_json: string | null }>();
  const value = row ? { noindex: row.noindex === 1, contentJson: row.content_json } : null;
  await store(cache, key, value);
  return value;
}

export async function readSeoLocaleRecord(database: Database, cache: Cache | undefined, pageId: string, locale: string, prefetched?: string | null): Promise<CachedSeoLocale | null> {
  const key = seoLocaleCacheKey(pageId, locale);
  const stored = await readStored<CachedSeoLocale>(cache, key, prefetched);
  if (stored !== undefined) return stored;
  const db = orm(database);
  const row = await db
    .table("cms_seo_locales")
    .select("title", "description", "keywords", "image_json", "noindex")
    .where("page_id", pageId)
    .where("locale", locale.toLowerCase())
    .first<SeoLocaleRow>();
  const value = row ? seoLocaleRecord(row) : null;
  await store(cache, key, value);
  return value;
}

export async function refreshPageSeoLocale(database: Database, cache: Cache, pageId: string, locale: string) {
  const key = seoLocaleCacheKey(pageId, locale);
  await enqueueCacheKey(cache, key, async () => {
    await store(cache, key, await readSeoLocaleRecord(database, undefined, pageId, locale));
  });
}

export async function readColdSeoLocales(database: Database, cache: Cache | undefined, pageId: string, locale: string, defaultLocale: string) {
  const active = locale.toLowerCase();
  const fallback = defaultLocale.toLowerCase();
  const rows = await orm(database)
    .table("cms_seo_locales")
    .selectRaw("locale, title, description, keywords, image_json, noindex, CASE WHEN locale = ? THEN 1 WHEN locale = ? THEN 2 ELSE 0 END AS locale_role", active, fallback)
    .whereRaw("page_id = ? AND (locale IN (?, ?) OR noindex = ?)", pageId, active, fallback, 1)
    .getResult<SeoLocaleRow & { locale: string; locale_role: number }>();
  const noindexLocales: string[] = [];
  let current: CachedSeoLocale | null = null;
  let source: CachedSeoLocale | null = null;
  for (const row of rows.results) {
    if (row.noindex === 1) noindexLocales.push(row.locale);
    if (Number(row.locale_role) === 1) current = seoLocaleRecord(row);
    if (Number(row.locale_role) === 2) source = seoLocaleRecord(row);
  }
  await writeRefCache(cache, [
    [seoLocaleCacheKey(pageId, active), current],
    [seoNoindexCacheKey(pageId), noindexLocales],
    ...(active === fallback ? [] : [[seoLocaleCacheKey(pageId, fallback), source] as const]),
  ]);
  return { current, source, noindexLocales };
}

function seoLocaleRecord(row: SeoLocaleRow): CachedSeoLocale {
  return { title: row.title, description: row.description, keywords: row.keywords, imageJson: row.image_json, noindex: row.noindex === 1 };
}

export async function readSeoNoindexLocales(database: Database, cache: Cache | undefined, pageId: string, prefetched?: string | null): Promise<string[]> {
  const key = seoNoindexCacheKey(pageId);
  const stored = await readStored<string[]>(cache, key, prefetched);
  if (stored !== undefined) return stored ?? [];
  const db = orm(database);
  const rows = await db
    .table("cms_seo_locales")
    .select("locale")
    .where("page_id", pageId)
    .where("noindex", 1)
    .getResult<{ locale: string }>();
  const value = rows.results.map((row) => row.locale);
  await store(cache, key, value);
  return value;
}

export async function refreshPayloadRecords(
  database: Database,
  cache: Cache,
  report?: (progress: PayloadRecordProgress) => void,
) {
  const db = orm(database);
  const pages = await db
    .table("cms_pages")
    .select(
      "id",
      "module_id",
      "route_prefix",
      "route_key",
      "route_path",
      "template_key",
      "status",
      "content_json",
    )
    .getResult<{
      id: string;
      module_id: string;
      route_prefix: string;
      route_key: string;
      route_path: string;
      template_key: string;
      status: string;
      content_json: string | null;
    }>();
  const pageIds = new Set<string>();
  const pageModule = new Map<string, string>();
  for (let index = 0; index < pages.results.length; index += 1) {
    const row = pages.results[index];
    if (!row) continue;
    report?.({ phase: "pages", index: index + 1, total: pages.results.length });
    pageIds.add(row.id);
    pageModule.set(row.id, row.module_id);
    await rememberPageRecord(cache, row.id, {
      routePath: row.route_path,
      routeKey: row.route_key,
      routePrefix: row.route_prefix,
      templateKey: row.template_key,
      status: row.status,
      content: pageBody(row.content_json == null ? "{}" : row.content_json),
    });
  }
  const localeRows = await db
    .table("cms_page_locales")
    .where("published", 1)
    .select("page_id", "locale", "content_json")
    .getResult<{ page_id: string; locale: string; content_json: string }>();
  const localeKeys = new Set<string>();
  for (let index = 0; index < localeRows.results.length; index += 1) {
    const row = localeRows.results[index];
    if (!row) continue;
    report?.({ phase: "locales", index: index + 1, total: localeRows.results.length });
    const key = pageLocaleCacheKey(row.page_id, row.locale);
    localeKeys.add(key);
    await store(cache, key, objectContent(row.content_json));
  }
  const seoPages = await db
    .table("cms_seo_pages")
    .select("page_id", "noindex", "content_json")
    .getResult<{ page_id: string; noindex: number; content_json: string | null }>();
  const seoLocales = await db
    .table("cms_seo_locales")
    .select("page_id", "locale", "title", "description", "keywords", "image_json", "noindex")
    .getResult<{
      page_id: string;
      locale: string;
      title: string | null;
      description: string | null;
      keywords: string | null;
      image_json: string | null;
      noindex: number;
    }>();
  const seoByPage = new Map<string, { noindex: number; content_json: string | null }>();
  for (const row of seoPages.results) seoByPage.set(row.page_id, row);
  const seoLocaleKeys = new Set<string>();
  const hiddenByPage = new Map<string, string[]>();
  const seoTotal = pageIds.size + seoLocales.results.length;
  let seoIndex = 0;
  for (const pageId of pageIds) {
    seoIndex += 1;
    report?.({ phase: "seo", index: seoIndex, total: Math.max(seoTotal, 1) });
    const page = seoByPage.get(pageId);
    await store(cache, seoPageCacheKey(pageId), page ? { noindex: page.noindex === 1, contentJson: page.content_json } : null);
  }
  for (const row of seoLocales.results) {
    seoIndex += 1;
    report?.({ phase: "seo", index: seoIndex, total: Math.max(seoTotal, 1) });
    if (!pageIds.has(row.page_id)) continue;
    const key = seoLocaleCacheKey(row.page_id, row.locale);
    seoLocaleKeys.add(key);
    if (row.noindex === 1) {
      const hidden = hiddenByPage.get(row.page_id) ?? [];
      hidden.push(row.locale);
      hiddenByPage.set(row.page_id, hidden);
    }
    await store(cache, key, seoLocaleRecord(row));
  }
  for (const pageId of pageIds) await store(cache, seoNoindexCacheKey(pageId), hiddenByPage.get(pageId) ?? []);
  const seenEntries = new Set<string>();
  const seenEntryPages = new Set<string>();
  const groups: { moduleId: string; layout: EntityLayout; ids: string[] }[] = [];
  let entryTotal = 0;
  for (const item of await layouts(database)) {
    const db = orm(database);
    const rows = await db
      .table(fromExpression(quoteIdent(item.layout.table)))
      .selectRaw("id")
      .getResult<{ id: string }>();
    const ids = rows.results.map((row) => row.id);
    entryTotal += ids.length;
    groups.push({ moduleId: item.moduleId, layout: item.layout, ids });
  }
  const listKeys = new Set<string>();
  let entryIndex = 0;
  for (const group of groups) {
    for (const key of await warmEntryLists(database, cache, group.moduleId, group.layout.table)) listKeys.add(key);
    for (let offset = 0; offset < group.ids.length; offset += 100) {
      const chunk = group.ids.slice(offset, offset + 100);
      const loaded = await readEntryFieldsByIds(database, group.layout, group.moduleId, chunk);
      for (const id of chunk) {
        entryIndex += 1;
        report?.({ phase: "entries", index: entryIndex, total: Math.max(entryTotal, 1) });
        const row = loaded.get(id);
        const value = row ? snapshot(row) : null;
        if (!value) {
          await store(cache, entryCacheKey(id), null);
          continue;
        }
        seenEntries.add(value.id);
        if (value.pageId && pageModule.get(value.pageId) === value.moduleId) {
          seenEntryPages.add(value.pageId);
          await store(cache, entryPageCacheKey(value.pageId), value);
        }
        await store(cache, entryCacheKey(value.id), value);
      }
      await discardSupersededEntries(database, cache, [{ layout: group.layout, rows: loaded }]);
    }
  }
  const stale: string[] = [];
  for (const key of await cache.list()) {
    if ((key.startsWith("entry-list:") || key.startsWith("module-list:")) && !listKeys.has(key)) await cache.delete(key);
    if (stalePayloadKey(key, { pageIds, localeKeys, seoLocaleKeys, entries: seenEntries, entryPages: seenEntryPages })) stale.push(key);
  }
  if (!stale.length) {
    report?.({ phase: "reconcile", index: 1, total: 1 });
    return;
  }
  for (let index = 0; index < stale.length; index += 1) {
    const key = stale[index];
    if (!key) continue;
    report?.({ phase: "reconcile", index: index + 1, total: stale.length });
    await store(cache, key, null);
  }
}

function quoteIdent(value: string) {
  return `"${value.replaceAll("\"", "\"\"")}"`;
}

function stalePayloadKey(key: string, kept: Readonly<{
  pageIds: ReadonlySet<string>;
  localeKeys: ReadonlySet<string>;
  seoLocaleKeys: ReadonlySet<string>;
  entries: ReadonlySet<string>;
  entryPages: ReadonlySet<string>;
}>) {
  if (key.startsWith("page-locale:")) return !kept.localeKeys.has(key);
  if (key.startsWith("seo-locale:")) return !kept.seoLocaleKeys.has(key);
  if (key.startsWith("seo-noindex:")) return !kept.pageIds.has(key.slice("seo-noindex:".length));
  if (key.startsWith("seo-page:")) return !kept.pageIds.has(key.slice("seo-page:".length));
  if (key.startsWith("entry-page:")) return !kept.entryPages.has(key.slice("entry-page:".length));
  if (key.startsWith("entry:")) return !kept.entries.has(key.slice("entry:".length));
  if (key.startsWith("page:")) return !kept.pageIds.has(key.slice("page:".length));
  return false;
}

export async function refreshPageSeoBundle(database: Database, cache: Cache | undefined, pageId: string) {
  const db = orm(database);
  const page = await db
    .table("cms_seo_pages")
    .select("noindex", "content_json")
    .where("page_id", pageId)
    .first<{ noindex: number; content_json: string | null }>();
  await store(cache, seoPageCacheKey(pageId), page ? { noindex: page.noindex === 1, contentJson: page.content_json } : null);
  const locales = await db
    .table("cms_seo_locales")
    .select("locale", "title", "description", "keywords", "image_json", "noindex")
    .where("page_id", pageId)
    .getResult<{
      locale: string;
      title: string | null;
      description: string | null;
      keywords: string | null;
      image_json: string | null;
      noindex: number;
    }>();
  const kept = new Set<string>();
  const hidden: string[] = [];
  for (const row of locales.results) {
    const key = seoLocaleCacheKey(pageId, row.locale);
    kept.add(key);
    if (row.noindex === 1) hidden.push(row.locale);
    await store(cache, key, { title: row.title, description: row.description, keywords: row.keywords, imageJson: row.image_json, noindex: row.noindex === 1 });
  }
  await store(cache, seoNoindexCacheKey(pageId), hidden);
  await nullDroppedLocaleKeys(database, cache, kept, (locale) => seoLocaleCacheKey(pageId, locale));
}

async function nullDroppedLocaleKeys(
  database: Database,
  cache: Cache | undefined,
  kept: ReadonlySet<string>,
  keyFor: (locale: string) => string,
) {
  if (!cache) return;
  const site = await readSiteRecord(cmsConfigFrom(database));
  const locales = new Set<string>();
  for (const locale of site?.value.supportedLocales ?? []) locales.add(locale.toLowerCase());
  if (site?.value.defaultLocale) locales.add(site.value.defaultLocale.toLowerCase());
  const db = orm(database);
  const removed = await db.table("cms_seo_locale_removals").select("locale").getResult<{ locale: string }>();
  for (const row of removed.results) if (row.locale) locales.add(row.locale.toLowerCase());
  await Promise.all([...locales].map(async (locale) => {
    const key = keyFor(locale);
    if (kept.has(key)) return;
    const current = await cache.get(key);
    if (current === null || current === "null") return;
    await cache.put(key, "null");
  }));
}

function pageBody(json: string | null | undefined): JsonValue | null {
  if (typeof json !== "string" || !json) return null;
  try { return JSON.parse(json) as JsonValue; } catch { return null; }
}

function objectContent(json: string | undefined): JsonValue | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as JsonValue;
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
