import { maximumCacheKeyLength, type Cache } from "@platform/cache/contracts.ts";

const maximumKeys = 512;
const maximumHintLength = 128 * 1024;
const hintTtl = 86_400;
const prefixes = ["entry:", "asset:", "cms:asset-generation:", "ref-page-path:", "link:"];

function isReferenceKey(key: unknown): key is string {
  return typeof key === "string" && key.length <= maximumCacheKeyLength && prefixes.some(prefix => key.startsWith(prefix));
}

function readHints(raw: string | null | undefined) {
  if (!raw || raw.length > maximumHintLength) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.slice(0, maximumKeys).filter(isReferenceKey))] : [];
  } catch {
    return [];
  }
}

export function prefetchReferenceCache(cache: Cache, hintKey: string, raw: Promise<string | null | undefined>) {
  const reads = new Set<string>();
  const batchSize = cache.getManyBatchSize ?? 256;
  const hints = raw.then(readHints, () => []);
  const prefetched = hints.then(async keys => {
    const batches = [];
    for (let start = 0; start < keys.length; start += batchSize) {
      const batch = keys.slice(start, start + batchSize);
      batches.push(cache.getMany(batch).then(values => batch.map((key, index) => [key, values[index] ?? null] as const), () => []));
    }
    return new Map((await Promise.all(batches)).flat().filter((entry): entry is readonly [string, string] => entry[1] !== null));
  });
  function remember(key: string) {
    if (!isReferenceKey(key)) return false;
    if (reads.size < maximumKeys) reads.add(key);
    return true;
  }
  const reader: Cache = {
    ...cache,
    async get(key) {
      if (!remember(key)) return cache.get(key);
      const values = await prefetched;
      const value = values.get(key);
      values.delete(key);
      return value ?? cache.get(key);
    },
    async getMany(keys) {
      if (!keys.map(remember).some(Boolean)) return cache.getMany(keys);
      const values = await prefetched;
      const hits = keys.map(key => values.get(key));
      for (const key of keys) values.delete(key);
      const missing = keys.filter((_, index) => hits[index] === undefined);
      const fresh = missing.length ? await cache.getMany(missing) : [];
      let position = 0;
      return hits.map(value => value ?? fresh[position++] ?? null);
    },
  };
  return {
    reader,
    async store() {
      const previous = await hints;
      if (!reads.size || (reads.size === previous.length && previous.every(key => reads.has(key)))) return;
      const serialized = JSON.stringify([...reads]);
      if (serialized.length <= maximumHintLength) await cache.put(hintKey, serialized, { expirationTtl: hintTtl });
    },
  };
}
