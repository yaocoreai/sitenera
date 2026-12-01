import { readCacheMany, writeRefCache, writeRefsInBatches, type RefCacheRecord } from "./ref-cache.ts";
import { createModuleCatalogReader, type ModuleCatalogReader } from "../module/service.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import type { CmsResourceDescriptor, PublicRefs } from "../value/resources.ts";
import { translatePageDocuments, type TranslationHost } from "./fields.ts";
import { collectRefs, type CmsRefKey } from "./ref-scan.ts";
import { createEntryRefill, type ReferenceEntryReads } from "./record-cache.ts";

export type { CmsRefKey } from "./ref-scan.ts";

export const cmsRefQueryLimit = 80;


export function linkCacheKey(id: string) {
  return `link:${id}`;
}

export function assetCacheKey(id: string, storageBase = "") {
  return storageBase.startsWith("http://localhost:")
    ? `asset:site-storage:${storageBase}:${id}`
    : storageBase ? `asset:${storageBase}:${id}` : `asset:${id}`;
}

export function assetPublicationGenerationKey(id: string) {
  return `cms:asset-generation:${id}`;
}

export type CmsRefContext = Readonly<{
  database: Database;
  siteId: string;
  locale: string;
  host: TranslationHost;
  translation?: Translation;
  cache?: Cache;
  publicStorageBase?: string;
  moduleCatalog?: ModuleCatalogReader;
  entryGeneration?: string;
  assetBundleGeneration?: string | null;
  entryRefill?: ReturnType<typeof createEntryRefill>;
  readAssetsFromDatabase?: boolean;
  referenceEntryReads?: ReferenceEntryReads;
  embeds: ReadonlySet<string>;
  followEntryPages?: boolean;
  matches(reference: string): boolean;
  readCache(key: string): Promise<unknown>;
  writeCache(key: string, value: unknown): Promise<void>;
  writeCacheMany?(entries: readonly RefCacheRecord[]): Promise<void>;
  versionedCache?: Readonly<{
    get(key: string): unknown;
    stage(entries: readonly RefCacheRecord[]): void;
  }>;
}>;

export type CmsRefTranslation = Readonly<{
  key: string;
  source: JsonValue;
  apply(translated: JsonValue | undefined): readonly CmsRefKey[];
}>;

export type CmsResolvedRef = Readonly<{
  reference: string;
  id: string;
  record: JsonValue;
  refs: readonly CmsRefKey[];
  translations: readonly CmsRefTranslation[];
  localeComplete?: boolean;
  reveal?: () => readonly CmsRefKey[];
}>;

export type CmsRefResolver = CmsResourceDescriptor & Readonly<{
  types: readonly string[];
  resolve(ctx: CmsRefContext, refs: readonly CmsRefKey[]): Promise<readonly CmsResolvedRef[]>;
}>;

export type CmsEmptyResolver = Readonly<{
  name: "empty";
  types: readonly string[];
  embeds: readonly string[];
}>;

export type CmsTypeCatalog = Readonly<{
  empty: CmsEmptyResolver;
  resolvers: readonly CmsRefResolver[];
  /** Field types the public catalog accepts. */
  types: readonly string[];
  embeds: ReadonlySet<string>;
  matches(reference: string): boolean;
}>;

export type { PublicRefs } from "../value/resources.ts";

export async function resolvePublicRefs(input: Readonly<{
  database: Database;
  cache?: Cache;
  translation?: Translation;
  host: TranslationHost;
  locale: string;
  catalog: CmsTypeCatalog;
  initial: readonly CmsRefKey[];
  publicStorageBase?: string;
  moduleCatalog?: ModuleCatalogReader;
  entryGeneration?: string;
  assetBundleGeneration?: string | null;
  followEntryPages?: boolean;
  visited?: Set<string>;
  into?: PublicRefs;
  stagedAssets?: Map<string, unknown>;
  readAssetsFromDatabase?: boolean;
  referenceEntryReads?: ReferenceEntryReads;
}>): Promise<{ refs: PublicRefs; complete: boolean; visited: Set<string> }> {
  const staged = input.stagedAssets ?? (input.cache?.putMany ? new Map<string, unknown>() : undefined);
  const entryRefill = input.referenceEntryReads ? undefined : createEntryRefill(input.database, input.cache);
  const ctx: CmsRefContext = {
    database: input.database,
    moduleCatalog: input.moduleCatalog ?? createModuleCatalogReader(input.database, input.cache),
    siteId: input.host.siteId,
    locale: input.locale,
    host: input.host,
    translation: input.translation,
    entryGeneration: input.entryGeneration,
    assetBundleGeneration: input.assetBundleGeneration,
    entryRefill,
    readAssetsFromDatabase: input.readAssetsFromDatabase,
    referenceEntryReads: input.referenceEntryReads,
    ...(input.cache ? { cache: input.cache } : {}),
    ...(input.publicStorageBase ? { publicStorageBase: input.publicStorageBase } : {}),
    embeds: input.catalog.embeds,
    ...(input.followEntryPages === false ? { followEntryPages: false } : {}),
    matches: input.catalog.matches,
    async readCache(key) {
      if (!input.cache) return undefined;
      const cached = await input.cache.get(key);
      if (cached === null) return undefined;
      try {
        return JSON.parse(cached) as unknown;
      } catch {
        return undefined;
      }
    },
    async writeCache(key, value) {
      if (!input.cache || value === undefined) return;
      await input.cache.put(key, JSON.stringify(value));
    },
    writeCacheMany: entries => writeRefCache(input.cache, entries),
    versionedCache: staged && {
      get: key => staged.get(key),
      stage(entries) {
        for (const [key, value] of entries) staged.set(key, value);
      },
    },
  };
  const visited = input.visited ?? new Set<string>();
  const refs = input.into ?? {};
  let pending = rememberRefs(visited, input.catalog.matches, input.initial);
  let complete = true;
  const waiting: CmsRefTranslation[] = [];
  const translatedValues = new Map<string, JsonValue | undefined>();
  while (pending.length || waiting.length) {
    while (pending.length) {
      const round = pending;
      pending = [];
      const grouped = new Map<CmsRefResolver, CmsRefKey[]>();
      for (const ref of round) {
        const resolver = input.catalog.resolvers.find((item) => item.matches(ref.reference));
        if (!resolver) continue;
        const list = grouped.get(resolver) ?? [];
        list.push(ref);
        grouped.set(resolver, list);
      }
      const loaded = (await Promise.all([...grouped.entries()].map(async ([resolver, items]) => {
        const rows = await resolver.resolve(ctx, items);
        return rows.map((item) => ({ resolver, item }));
      }))).flat();
      complete = complete && loaded.every(({ item }) => item.localeComplete !== false);
      const next: CmsRefKey[] = [];
      for (const { resolver, item } of loaded) {
        resolver.place(refs, item.reference, item.record);
        next.push(...item.refs);
        waiting.push(...item.translations);
        if (item.reveal) next.push(...item.reveal());
        else next.push(...collectRefs([item.record], input.catalog.matches));
      }
      pending = rememberRefs(visited, input.catalog.matches, next);
    }
    if (!waiting.length) break;
    const batch = waiting.splice(0, waiting.length);
    const missing = [...new Set(batch.map((task) => task.key))].filter((key) => !translatedValues.has(key));
    if (missing.length) {
      const translated = await translatePageDocuments(input.database, input.translation, input.host, input.locale, missing);
      complete = complete && translated.complete;
      for (const key of missing) translatedValues.set(key, translated.value(key));
    }
    pending = rememberRefs(visited, input.catalog.matches, batch.flatMap((task) => task.apply(translatedValues.get(task.key))));
  }
  await Promise.all([!input.stagedAssets && staged?.size ? writeRefCache(input.cache, [...staged]) : undefined, entryRefill?.publish()]);
  return { refs, complete, visited };
}

function rememberRefs(visited: Set<string>, matches: (reference: string) => boolean, incoming: readonly CmsRefKey[]) {
  const fresh: CmsRefKey[] = [];
  for (const ref of incoming) {
    if (!ref.id || !matches(ref.reference)) continue;
    const key = `${ref.reference}\0${ref.id}`;
    if (visited.has(key)) continue;
    visited.add(key);
    fresh.push(ref);
  }
  return fresh;
}

export async function readCachedRecords<T extends { id: string }>(
  ctx: CmsRefContext,
  cacheKey: (id: string) => string,
  ids: readonly string[],
  accept: (value: unknown) => value is T,
  query: (missing: readonly string[]) => Promise<readonly T[]>,
) {
  const map = new Map<string, T>();
  const missing: string[] = [];
  const unique = [...new Set(ids)];
  const raw = ctx.cache ? await readCacheMany(ctx.cache, unique.map((id) => cacheKey(id))) : unique.map(() => null);
  for (const [index, id] of unique.entries()) {
    const cached = parseCachedJson(raw[index] ?? null);
    if (accept(cached)) map.set(id, cached);
    else missing.push(id);
  }
  for (let index = 0; index < missing.length; index += cmsRefQueryLimit) {
    const chunk = missing.slice(index, index + cmsRefQueryLimit);
    if (!chunk.length) continue;
    const rows = await query(chunk);
    for (const row of rows) map.set(row.id, row);
    await writeResolvedRefs(ctx, rows.map(row => [cacheKey(row.id), row]));
  }
  return map;
}

export function writeResolvedRefs(ctx: CmsRefContext, entries: readonly RefCacheRecord[]) {
  if (ctx.writeCacheMany) return ctx.writeCacheMany(entries);
  return writeRefsInBatches(entries, ([key, value]) => ctx.writeCache(key, value));
}

function parseCachedJson(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

