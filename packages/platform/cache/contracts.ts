export interface Cache {
  readonly readsKeysIndividually?: boolean;
  readonly getManyBatchSize?: number;
  get(key: string): Promise<string | null>;
  getMany(keys: readonly string[]): Promise<readonly (string | null)[]>;
  acquireLease?(key: string, ttlMs: number): Promise<(() => Promise<void>) | null | undefined>;
  watchLeaseRelease?(key: string, notify: () => void): { ready(): boolean; close(): void };
  getWithLocaleGeneration?(key: string, generationPrefix: string): Promise<LocalizedCacheValue | undefined>;
  getVersionedDocument?(input: VersionedDocumentLookup): Promise<Readonly<{
    state: DocumentCacheValues;
    varied: boolean;
    value: LocalizedCacheValue;
  }> | undefined>;
  getVersionedSnapshot?(keys: readonly string[], versionOffset: number, keyPrefix: string): Promise<VersionedSnapshotValues | undefined>;
  putIfVersionsMatch?(key: string, value: string, versions: readonly CacheVersion[], expirationTtl: number): Promise<boolean | undefined>;
  put(
    key: string,
    value: string,
    options?: Readonly<{ expirationTtl?: number }>,
  ): Promise<void>;
  putMany?(entries: readonly (readonly [key: string, value: string])[]): Promise<void>;
  putIfAbsent?(key: string, value: string, options?: Readonly<{ expirationTtl?: number }>): Promise<boolean>;
  compareAndSwap?(changes: readonly CacheChange[]): Promise<readonly boolean[]>;
  delete(key: string): Promise<void>;
  list(): Promise<readonly string[]>;
  listByPrefix?(prefixes: readonly string[]): Promise<readonly string[]>;
}

export type CacheChange = readonly [key: string, expected: string | null, value: string | null];
export type CacheVersion = readonly [key: string, expected: string | null];

export type VersionedSnapshotValues = Readonly<{
  values: readonly (string | null)[];
  snapshot?: Readonly<{ key: string; value: string | null }>;
}>;

export type LocalizedCacheValue = Readonly<{
  snapshot: string | null;
  locale: string | null;
  generation: string | null;
}>;

export type DocumentCacheValues = readonly [
  mode: string | null, documents: string | null, locales: string | null,
  html: string | null, path: string | null, htmlPath: string | null,
];

export type VersionedDocumentLookup = Readonly<{
  stateKeys: readonly [mode: string, documents: string, locales: string, html: string, path: string, htmlPath: string];
  documentPrefix: string;
  documentSuffix: string;
  consentToken: string;
  generationPrefix: string;
}>;

import { maximumCacheKeyLength } from "@platform/cache/limits.ts";

export { maximumCacheKeyLength };

export function assertCacheKey(key: string): string {
  if (typeof key !== "string" || key.length === 0 || key.length > maximumCacheKeyLength) {
    throw new Error("Invalid cache key");
  }
  return key;
}

export function assertExpirationTtl(ttl: number | undefined): number | undefined {
  if (ttl === undefined) return undefined;
  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new Error("Invalid cache expiration TTL");
  }
  return ttl;
}
