import { createHash } from "node:crypto";
import { orm } from "@platform/database/builder.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import { readQueryMemo } from "@platform/service/query-memo.ts";
import { moduleResource } from "../value/resources.ts";
import { moduleValueNames } from "../module/values.ts";
import { localizedPageContent } from "../theme/localized-page.ts";
import { pageDetailBase } from "../theme/details.ts";
import {
  groupFields,
  overlayLocalizedFields,
  readFields,
  translatedDocument,
  uniqueOwners,
  type FieldOwner,
  type FieldRow,
} from "../page/fields.ts";
import { collectKnownFieldRefs, collectRefs, parseStoredJson } from "../page/ref-scan.ts";
import { readCacheMany, writeRefCache, type RefCacheRecord } from "../page/ref-cache.ts";
import { cmsEmbedListsValues, cmsValueBehavior } from "../value/behavior.ts";
import type { CmsRefContext, CmsRefKey, CmsRefResolver, CmsRefTranslation, CmsResolvedRef } from "../page/ref-type.ts";
import { readKnownEntryRecords, readPageLocaleRecords, type CachedEntry } from "../page/record-cache.ts";
import { entryStorageFromRow } from "./entity-layout.ts";
import { createModuleCatalogReader, type CachedModule } from "../module/service.ts";
import { readEntryRows } from "./entity-lookup.ts";
import type { LoadedEntryFields } from "../page/fields.ts";

type EntryRow = {
  id: string;
  module_id: string;
  status: string;
  parent_entry_id: string | null;
  page_id: string | null;
  module_key: string;
  module_status: string;
  content_json: string | null;
  route_path: string | null;
  parent_module_id: string | null;
  locale_content: JsonValue | null;
};

export const moduleRef: CmsRefResolver = {
  ...moduleResource,
  types: moduleValueNames,
  async resolve(ctx: CmsRefContext, refs: readonly CmsRefKey[]): Promise<readonly CmsResolvedRef[]> {
    const moduleCatalog = ctx.moduleCatalog ?? createModuleCatalogReader(ctx.database, ctx.cache);
    const catalog = await moduleCatalog();
    const { rows, loaded } = await readEntries(ctx, refs, catalog);
    const active = refs.flatMap((ref) => {
      const moduleKey = ref.reference.slice("module.".length);
      const row = rows.get(`${moduleKey}\0${ref.id}`);
      if (!row || row.status !== "active" || row.module_status !== "active") return [];
      return [{ ref, row }];
    });
    const fields = await readFields(ctx.database, uniqueOwners(active.flatMap(({ row }) => ownersFor(row))), ctx.cache, loaded, moduleCatalog);
    const localeComplete = await overlayLocalizedFields(ctx.database, ctx.translation, ctx.host, ctx.locale, fields);
    return active.map(({ ref, row }) => ({ ...resolveEntry(ctx, ref, row, fields), localeComplete }));
  },
};

function resolveEntry(ctx: CmsRefContext, ref: CmsRefKey, row: EntryRow, fields: readonly FieldRow[]): CmsResolvedRef {
  const entryFields = fields.filter((field) => field.scope === "entry" && field.ownerId === row.id);
  const parentFields = row.parent_entry_id
    ? fields.filter((field) => field.scope === "parentEntry" && field.ownerId === row.parent_entry_id)
    : [];
  const followPage = followsEntryPage(ctx);
  const pageContent = followPage && row.content_json ? parseStoredJson(row.content_json) : null;
  const pageDocument = !followPage || row.locale_content === null ? pageContent : localizedPageContent(pageContent, row.locale_content);
  const pageKey = followPage && row.page_id && !row.locale_content ? pageDetailBase(ctx.siteId, row.module_id, row.id) : undefined;
  const pageSource: JsonValue = pageContent ?? {};
  const record: { id: string; moduleKey: string; path?: string; fields: JsonValue } = {
    id: row.id,
    moduleKey: row.module_key,
    fields: {},
  };
  if (row.route_path) record.path = row.route_path;
  const translations: CmsRefTranslation[] = [];
  const sameModule = `module.${row.module_key}`;
  const fieldRefs = [...entryFields, ...parentFields].flatMap((field) => {
    const behavior = cmsValueBehavior(field.fieldType);
    if (behavior && cmsEmbedListsValues(behavior.embed)) return [];
    return [
      ...collectKnownFieldRefs(field.source, field.fieldType, ctx.embeds, ctx.matches),
      ...collectKnownFieldRefs(field.value, field.fieldType, ctx.embeds, ctx.matches),
    ];
  }).filter((ref) => ref.reference !== sameModule);
  if (pageKey) {
    translations.push({
      key: pageKey,
      source: pageSource,
      apply(translated: JsonValue | undefined) {
        return collectRefs([translatedDocument(translated, pageSource)], ctx.matches);
      },
    });
  }
  return {
    reference: ref.reference,
    id: ref.id,
    record,
    refs: [
      ...(followPage ? collectRefs([pageDocument], ctx.matches) : []),
      ...fieldRefs,
    ],
    translations,
    reveal() {
      record.fields = groupFields(entryFields);
      return [];
    },
  };
}

function followsEntryPage(ctx: CmsRefContext) {
  if (ctx.followEntryPages === false) return false;
  return ctx.locale.trim().toLowerCase() !== ctx.host.defaultLocale.toLowerCase();
}

function ownersFor(row: EntryRow): FieldOwner[] {
  const owners: FieldOwner[] = [{
    moduleId: row.module_id,
    ownerId: row.id,
    scope: "entry",
  }];
  if (row.parent_entry_id && row.parent_module_id) {
    owners.push({
      moduleId: row.parent_module_id,
      ownerId: row.parent_entry_id,
      scope: "parentEntry",
    });
  }
  return owners;
}

async function readEntries(ctx: CmsRefContext, refs: readonly CmsRefKey[], catalog: readonly CachedModule[]) {
  const byKey = new Map(catalog.map((module) => [module.key, module]));
  const storageByModule = new Map<CachedModule, ReturnType<typeof entryStorageFromRow> | null>();
  const storageFor = (module: CachedModule) => {
    const cached = storageByModule.get(module);
    if (cached !== undefined) return cached;
    const storage = entryStorageFromRow({ key: module.key, fixed_schema_json: module.fixedSchemaJson, entity_active: module.entityActive ? 1 : 0 }) ?? null;
    storageByModule.set(module, storage);
    return storage;
  };
  const unmatched: string[] = [];
  const requests = refs.flatMap((ref) => {
    const module = byKey.get(ref.reference.slice("module.".length));
    if (!module) return [];
    const storage = storageFor(module);
    if (storage) return [{ entryId: ref.id, moduleId: module.id, layout: storage.layout }];
    unmatched.push(ref.id);
    return [];
  });
  const followPage = followsEntryPage(ctx);
  const routePaths = followPage ? undefined : new Map<string, string | null>();
  const known = await readReferenceEntries(ctx, requests, routePaths);
  const plain = await readEntryRows(ctx.database, unmatched);
  const matched = refs.flatMap((ref) => {
    const module = byKey.get(ref.reference.slice("module.".length));
    const cached = known.get(ref.id);
    if (module && cached && cached.moduleId === module.id) return [{ module, entry: cached }];
    const row = plain.get(ref.id);
    return module && row && String(row.module_id) === module.id ? [{ module, entry: plainEntry(row) }] : [];
  });
  const parentIds = new Map<CachedModule, Set<string>>();
  for (const { module, entry } of matched) {
    const parentModule = module.parentKey ? byKey.get(module.parentKey) : undefined;
    if (!parentModule || !entry.parentEntryId) continue;
    if (known.get(entry.parentEntryId)?.moduleId === parentModule.id) continue;
    let ids = parentIds.get(parentModule);
    if (!ids) {
      ids = new Set<string>();
      parentIds.set(parentModule, ids);
    }
    ids.add(entry.parentEntryId);
  }
  const parentRequests = [...parentIds].flatMap(([module, ids]) => {
    const storage = storageFor(module);
    return storage ? [...ids].map(entryId => ({ entryId, moduleId: module.id, layout: storage.layout })) : [];
  });
  const pageIds = [...new Set(matched.flatMap(({ entry }) => entry.pageId ? [entry.pageId] : []))];
  const [parents, pages, locales] = await Promise.all([
    readReferenceEntries(ctx, parentRequests),
    readReferencedPages(ctx, pageIds, followPage, routePaths),
    followPage ? readPageLocaleDocuments(ctx, pageIds) : new Map<string, JsonValue>(),
  ]);
  const loaded = new Map<string, LoadedEntryFields>();
  const rows = new Map<string, EntryRow>();
  for (const { module, entry } of matched) {
    loaded.set(entry.id, { fields: entry.fields, sourceReady: entry.sourceReady });
    const parentModule = module.parentKey ? byKey.get(module.parentKey) : undefined;
    const directParent = entry.parentEntryId ? known.get(entry.parentEntryId) : undefined;
    const loadedParent = entry.parentEntryId ? parents.get(entry.parentEntryId) : undefined;
    const parent = directParent && directParent.moduleId === parentModule?.id ? directParent
      : loadedParent && loadedParent.moduleId === parentModule?.id ? loadedParent : undefined;
    if (parent?.fields) loaded.set(parent.id, { fields: parent.fields, sourceReady: parent.sourceReady });
    const page = entry.pageId ? pages.get(entry.pageId) : undefined;
    rows.set(`${module.key}\0${entry.id}`, {
      id: entry.id,
      module_id: module.id,
      status: entry.status,
      parent_entry_id: parent?.id ?? null,
      page_id: entry.pageId,
      module_key: module.key,
      module_status: module.status,
      content_json: page?.content_json ?? null,
      route_path: page?.route_path ?? null,
      parent_module_id: parent?.moduleId ?? null,
      locale_content: entry.pageId ? locales.get(entry.pageId) ?? null : null,
    });
  }
  return { rows, loaded };
}

async function readReferenceEntries(ctx: CmsRefContext, requests: Parameters<typeof readKnownEntryRecords>[2],
  routePaths?: Map<string, string | null>) {
  const { cache, entryGeneration, referenceEntryReads, entryRefill, database } = ctx;
  const read = () => readKnownEntryRecords(database, referenceEntryReads ? undefined : cache, requests,
    { refill: entryRefill, routePaths, referenceReads: referenceEntryReads });
  if (!cache || cache.putMany || !database.batchConcurrentReads || !entryGeneration || referenceEntryReads || ctx.followEntryPages !== false ||
      requests.length < 20 || requests.length > 128) return read();
  const translationGeneration = readQueryMemo()?.translationGenerations?.get(ctx.locale);
  if (translationGeneration === undefined && ctx.locale !== ctx.host.defaultLocale) return read();
  const owners = new Map(requests.map(({ entryId, moduleId }) => [entryId, moduleId]));
  if (owners.size !== requests.length) return read();
  const identity = JSON.stringify([ctx.siteId, entryGeneration, ctx.locale, translationGeneration ?? null, [...owners].sort()]);
  const key = "entry-reference-bundle:v1:" + createHash("sha256").update(identity).digest("hex");
  const stored = parseStoredJson(await cache.get(key).catch(() => null));
  if (Array.isArray(stored) && stored.length === owners.size) {
    const cached = new Map<string, CachedEntry>();
    for (const value of stored) {
      if (isReferenceEntry(value) && owners.get(value.id) === value.moduleId) cached.set(value.id, value);
    }
    if (cached.size === owners.size) return cached;
  }
  const loaded = await readKnownEntryRecords(database, undefined, requests, { routePaths });
  const rows = [...loaded.values()];
  if (rows.length === owners.size && rows.every(row => row && owners.get(row.id) === row.moduleId &&
      (ctx.locale === ctx.host.defaultLocale || row.sourceReady))) {
    const body = JSON.stringify(rows);
    if (new TextEncoder().encode(body).byteLength <= 1024 * 1024) {
      const publish = cache.put(key, body, { expirationTtl: 3600 }).catch(() => undefined);
      const defer = readWorkersRequestWaitUntil();
      if (defer) defer(publish);
      else await publish;
    }
  }
  return loaded;
}

function isReferenceEntry(value: unknown): value is CachedEntry {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<CachedEntry>;
  return typeof row.id === "string" && typeof row.moduleId === "string" && typeof row.status === "string" &&
    typeof row.revision === "number" && typeof row.sourceReady === "boolean" &&
    (row.pageId === null || typeof row.pageId === "string") &&
    (row.parentEntryId === null || typeof row.parentEntryId === "string") &&
    !!row.fields && typeof row.fields === "object" && !Array.isArray(row.fields);
}

function refPagePathKey(pageId: string) {
  return `ref-page-path:${pageId}`;
}

async function readReferencedPages(ctx: CmsRefContext, pageIds: readonly string[], followPage: boolean, routePaths?: ReadonlyMap<string, string | null>) {
  const pages = new Map<string, { content_json?: string; route_path: string }>();
  if (!pageIds.length) return pages;
  const generation = ctx.entryGeneration;
  const cache = !followPage && generation && ctx.cache?.putMany && !ctx.cache.readsKeysIndividually ? ctx.cache : undefined;
  const writes: RefCacheRecord[] = [];
  const remember = (id: string, page: { content_json?: string; route_path: string }) => {
    pages.set(id, page);
    if (cache) writes.push([refPagePathKey(id), { generation, path: page.route_path }]);
  };
  const unresolved = pageIds.filter(id => {
    const path = routePaths?.get(id);
    if (path === undefined) return true;
    if (path !== null) remember(id, { route_path: path });
    return false;
  });
  const cached = cache && unresolved.length ? await readCacheMany(cache, unresolved.map(refPagePathKey)).catch(() => []) : undefined;
  const missing = cached ? unresolved.filter((id, index) => {
    const entry = parseStoredJson(cached[index]);
    if (!entry || typeof entry !== "object" || !("generation" in entry) || entry.generation !== generation
      || !("path" in entry) || typeof entry.path !== "string") return true;
    pages.set(id, { route_path: entry.path });
    return false;
  }) : unresolved;
  const pageIdsPerQuery = 100;
  for (let offset = 0; offset < missing.length; offset += pageIdsPerQuery) {
    const chunk = missing.slice(offset, offset + pageIdsPerQuery);
    const rows = await orm(ctx.database)
      .table("cms_pages")
      .selectRaw(followPage ? "id,content_json,route_path" : "id,route_path")
      .whereRaw(`id in (${chunk.map(() => "?").join(",")})`)
      .statement(...chunk)
      .all<{ id: string; content_json?: string; route_path: string }>();
    for (const row of rows.results) remember(row.id, row);
  }
  if (writes.length) await writeRefCache(cache, writes).catch(() => undefined);
  return pages;
}

function plainEntry(row: Record<string, unknown>): CachedEntry {
  return {
    id: String(row.id),
    moduleId: String(row.module_id),
    pageId: row.page_id == null ? null : String(row.page_id),
    parentEntryId: row.parent_entry_id == null ? null : String(row.parent_entry_id),
    status: String(row.status),
    revision: Number(row.revision),
    fields: {},
    sourceReady: true,
  };
}

async function readPageLocaleDocuments(ctx: CmsRefContext, pageIds: readonly string[]) {
  const locale = ctx.locale.trim().toLowerCase();
  if (!pageIds.length || !locale || locale === ctx.host.defaultLocale.toLowerCase()) return new Map<string, JsonValue>();
  if (!ctx.host.supportedLocales.some((item) => item.toLowerCase() === locale)) return new Map<string, JsonValue>();
  return readPageLocaleRecords(ctx.database, ctx.cache, pageIds, locale);
}
