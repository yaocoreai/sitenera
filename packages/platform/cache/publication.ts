import type { Cache } from "./contracts.ts";
import { publicationCacheBypassed, readPublicationCache } from "./publication-read.ts";

export type PublicationRedisCache = Cache & Required<Pick<Cache,
  "putIfAbsent" | "putMany" | "compareAndSwap" | "acquireLease" | "watchLeaseRelease" | "listByPrefix"
>>;

const publicationPrefixes = [
  "host:", "page-document:", "page-document-generation:", "page-document-generation-observed:",
  "cms-translation-generation:", "consent-mode:", "document-render:",
  "public-page-snapshot:", "public-page-snapshot-build:", "public-page-snapshot-applied:",
  "public-page-snapshot-warm:", "public-page-snapshot-targets:", "public-routing-refill:",
  "route:", "layout:", "template:", "page:", "page-locale:", "entry:", "entry-page:",
  "entry-list:", "module-list:", "ref-page-path:", "asset:", "link:", "cms:asset-generation:",
  "seo-page:", "seo-locale:", "seo-noindex:", "consent:read-fill", "seo:read-fill",
  "sitemap-scan:", "merchant-feed:", "public-file:",
  "config:record:cms.", "config:public:cms.", "translation:digest:", "translation:source:digest:",
  "survey:site:", "survey:site-generation:",
];

const publicationKeys = new Set(["file-paths", "redirects", "modules", "seo", "seo-modules", "consent", "injections", "manifest"]);

function isPublicationKey(key: string) {
  return publicationKeys.has(key) || publicationPrefixes.some(prefix => key.startsWith(prefix));
}

export function splitPublicationCache(cache: PublicationRedisCache, publication: PublicationRedisCache): Cache {
  const shared = publication;
  publication = {
    ...shared,
    get: key => readPublicationCache(() => shared.get(key), () => null),
    getMany: keys => readPublicationCache(() => shared.getMany(keys), () => keys.map(() => null)),
    list: () => readPublicationCache(() => shared.list(), () => []),
    listByPrefix: prefixes => readPublicationCache(() => shared.listByPrefix(prefixes), () => []),
    getWithLocaleGeneration: async (key, prefix) => shared.getWithLocaleGeneration &&
      readPublicationCache(() => shared.getWithLocaleGeneration!(key, prefix), () => undefined),
    getVersionedDocument: async input => shared.getVersionedDocument &&
      readPublicationCache(() => shared.getVersionedDocument!(input), () => undefined),
    getVersionedSnapshot: async (keys, offset, prefix) => shared.getVersionedSnapshot &&
      readPublicationCache(() => shared.getVersionedSnapshot!(keys, offset, prefix), () => undefined),
    put: async (...args) => { if (!publicationCacheBypassed()) await shared.put(...args); },
    putMany: async entries => { if (!publicationCacheBypassed()) await shared.putMany(entries); },
    delete: async key => { if (!publicationCacheBypassed()) await shared.delete(key); },
    putIfAbsent: async (...args) => !publicationCacheBypassed() && shared.putIfAbsent(...args),
    compareAndSwap: async changes => publicationCacheBypassed() ? changes.map(() => false) : shared.compareAndSwap(changes),
    acquireLease: async (key, ttl) => publicationCacheBypassed() ? undefined : shared.acquireLease(key, ttl),
    watchLeaseRelease: (key, notify) => publicationCacheBypassed() ? { ready: () => false, close() {} } : shared.watchLeaseRelease(key, notify),
    putIfVersionsMatch: async (...args) => publicationCacheBypassed() ? false : shared.putIfVersionsMatch?.(...args),
  };
  const backend = (key: string) => isPublicationKey(key) ? publication : cache;
  const sameBackend = (key: string, keys: readonly string[]) => keys.every(name => backend(name) === backend(key));

  function inBatches<T>(items: readonly T[], key: (item: T) => string) {
    const batches = new Map<PublicationRedisCache, { positions: number[]; entries: T[] }>();
    items.forEach((item, index) => {
      const target = backend(key(item));
      let batch = batches.get(target);
      if (!batch) {
        batch = { positions: [], entries: [] };
        batches.set(target, batch);
      }
      batch.positions.push(index);
      batch.entries.push(item);
    });
    return batches;
  }

  return {
    getManyBatchSize: cache.getManyBatchSize,
    get: key => backend(key).get(key),
    async getMany(keys) {
      const values: (string | null)[] = new Array(keys.length);
      await Promise.all([...inBatches(keys, key => key)].map(async ([target, { entries, positions }]) => {
        const batch = await target.getMany(entries);
        positions.forEach((position, index) => { values[position] = batch[index] ?? null; });
      }));
      return values;
    },
    put: (key, value, options) => backend(key).put(key, value, options),
    delete: key => backend(key).delete(key),
    async list() {
      const [ordinary, published] = await Promise.all([cache.list(), publication.list()]);
      return [...ordinary.filter(key => !isPublicationKey(key)), ...published.filter(isPublicationKey)].sort();
    },
    async listByPrefix(prefixes) {
      const entirelyPublished = prefixes.every(prefix => publicationPrefixes.some(known => prefix.startsWith(known)));
      const [ordinary, published] = await Promise.all([
        entirelyPublished ? [] : cache.listByPrefix(prefixes),
        publication.listByPrefix(prefixes),
      ]);
      return [...ordinary.filter(key => !isPublicationKey(key)), ...published.filter(isPublicationKey)].sort();
    },
    putIfAbsent: (key, value, options) => backend(key).putIfAbsent(key, value, options),
    async putMany(entries) {
      await Promise.all([...inBatches(entries, ([key]) => key)].map(([target, batch]) => target.putMany(batch.entries)));
    },
    async compareAndSwap(changes) {
      const applied: boolean[] = new Array(changes.length);
      await Promise.all([...inBatches(changes, ([key]) => key)].map(async ([target, { entries, positions }]) => {
        const results = await target.compareAndSwap(entries);
        positions.forEach((position, index) => { applied[position] = results[index] === true; });
      }));
      return applied;
    },
    acquireLease: (key, ttl) => backend(key).acquireLease(key, ttl),
    watchLeaseRelease: (key, notify) => backend(key).watchLeaseRelease(key, notify),
    async getWithLocaleGeneration(key, prefix) {
      return sameBackend(key, [prefix]) ? backend(key).getWithLocaleGeneration?.(key, prefix) : undefined;
    },
    async getVersionedDocument(input) {
      const { documentPrefix, stateKeys, generationPrefix } = input;
      if (sameBackend(documentPrefix, [...stateKeys, generationPrefix])) {
        return backend(documentPrefix).getVersionedDocument?.(input);
      }
    },
    async getVersionedSnapshot(keys, offset, prefix) {
      return sameBackend(prefix, keys) ? backend(prefix).getVersionedSnapshot?.(keys, offset, prefix) : undefined;
    },
    async putIfVersionsMatch(key, value, versions, ttl) {
      if (sameBackend(key, versions.map(([name]) => name))) {
        return backend(key).putIfVersionsMatch?.(key, value, versions, ttl);
      }
    },
  };
}
