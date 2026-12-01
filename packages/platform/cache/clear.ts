import { cacheShardIndexName } from "@platform/cache/standalone.ts";
import { withRedis } from "@platform/cache/redis.ts";
import { readCacheDir, readCacheRedisUrl, readPublicationCacheRedisUrl, requireCacheRedisUrl } from "@platform/environment/read.ts";
import { resolveRepositoryPath } from "@platform/environment/repository.ts";
import { clearRemoteCache } from "@platform/cache/remote.ts";
import { readAppName, redisFeatureKey } from "@platform/redis/key.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import { assertCacheKey, type Cache } from "@platform/cache/contracts.ts";
import { documentGenerationKey } from "@platform/http/cache-control.ts";
import { documentVersionEpoch, documentVersionPrefix } from "@platform/cache/document-versions.ts";

const shardName = /^[0-9a-f]{2}$/;
const cacheFileName = /^[0-9a-f]{64}\.json$/;
const cacheTempName =
  /^[0-9a-f]{64}\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

type RedisScan = {
  scan(
    cursor: string,
    match: "MATCH",
    pattern: string,
    count: "COUNT",
    size: string,
  ): Promise<[string | number, string[]]>;
  del(...keys: string[]): Promise<number>;
};

type KvKey = { name?: string };

type KvPage = {
  keys?: readonly KvKey[];
  list_complete?: boolean;
  cursor?: string;
};

type KvList = {
  list(options: { cursor?: string; limit: number }): Promise<KvPage>;
  delete(key: string): Promise<void>;
};

type FsEntry = {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
};

type NodeClearModules = {
  lstat(path: string): Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }>;
  readdir(path: string, options: { withFileTypes: true }): Promise<FsEntry[]>;
  readdirNames(path: string): Promise<string[]>;
  rm(path: string, options: { force: boolean }): Promise<void>;
  rmdir(path: string): Promise<void>;
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
};

export type CacheBackend =
  | { kind: "file"; root: string }
  | { kind: "redis"; url: string; prefix: string }
  | { kind: "kv" };

export function fileCacheRoot(environment: Readonly<Record<string, unknown>>): string {
  const configured = readCacheDir(environment);
  return resolveRepositoryPath(configured ?? "packages/platform/runtime/cache");
}

export function redisCachePrefix(environment: Readonly<Record<string, unknown>>): string {
  return redisFeatureKey(readAppName(environment), "cache", "");
}

export function cacheBackend(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): CacheBackend {
  if (deployment === "workers") return { kind: "kv" };
  if (deployment === "container") {
    return {
      kind: "redis",
      url: requireCacheRedisUrl(environment),
      prefix: redisCachePrefix(environment),
    };
  }
  const url = readCacheRedisUrl(environment);
  if (url) return { kind: "redis", url, prefix: redisCachePrefix(environment) };
  return { kind: "file", root: fileCacheRoot(environment) };
}

export async function deleteCacheEntry(cache: Cache, key: string): Promise<{ key: string }> {
  const normalized = assertCacheKey(key);
  await cache.delete(normalized);
  return { key: normalized };
}

export async function runCacheCommand(input: {
  action: "delete" | "clear";
  deployment: ServiceDeployment;
  environment: Readonly<Record<string, unknown>>;
  key?: string;
}): Promise<{ key: string } | { removed: number }> {
  if (input.action === "delete") {
    if (!input.key) throw new Error("Cache key is required");
    const { openCache } = await import("@platform/cache/index.ts");
    return deleteCacheEntry(await openCache(input.deployment, input.environment), input.key);
  }
  if (isRemoteProxyEnabled(input.environment)) {
    return clearRemoteCache(input.environment);
  }
  const backend = cacheBackend(input.deployment, input.environment);
  if (backend.kind !== "kv") {
    const publication = readPublicationCacheRedisUrl(input.environment);
    if (backend.kind === "file") return clearFileCache(backend.root);
    const caches = await Promise.all([backend.url, ...(publication ? [publication] : [])].map(url => clearRedisUrl(url, backend.prefix)));
    return { removed: caches.reduce((sum, result) => sum + result.removed, 0) };
  }
  const epoch = documentVersionEpoch(input.environment.CLOUDFLARE_DOCUMENT_VERSION_EPOCH);
  if (!epoch) return clearKvCache(input.environment.SERVICE_CACHE);
  const { openCache } = await import("@platform/cache/index.ts");
  const cache = await openCache(input.deployment, input.environment);
  await cache.get(documentGenerationKey);
  const result = await clearKvCache(input.environment.SERVICE_CACHE);
  await cache.put(documentGenerationKey, crypto.randomUUID());
  return result;
}

export async function clearFileCache(root: string): Promise<{ removed: number }> {
  const [{ forgetFileCache }, modules] = await Promise.all([
    import("@platform/cache/standalone.ts"),
    loadNodeClearModules(),
  ]);
  const resolvedRoot = modules.resolve(root);
  forgetFileCache(resolvedRoot);
  let entries: FsEntry[];
  try {
    entries = await modules.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return { removed: 0 };
    throw error;
  }
  let removed = 0;
  try {
    for (const entry of entries) {
      if (!shardName.test(entry.name)) continue;
      const directory = modules.join(root, entry.name);
      const info = await modules.lstat(directory);
      if (info.isSymbolicLink()) {
        throw new Error(`Cache directory entry is a link: ${entry.name}`);
      }
      if (!info.isDirectory()) continue;
      removed += await clearShard(modules, directory, entry.name);
    }
    return { removed };
  } finally {
    forgetFileCache(resolvedRoot);
  }
}

export async function clearRedisCache(
  redis: RedisScan,
  prefix: string,
): Promise<{ removed: number }> {
  if (!prefix.endsWith(":cache:")) throw new Error("Cache prefix is invalid");
  let cursor = "0";
  let removed = 0;
  do {
    const scanned = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", "200");
    cursor = String(scanned[0]);
    const keys = scanned[1];
    if (keys.length > 0) removed += await redis.del(...keys);
  } while (cursor !== "0");
  return { removed };
}

export async function clearKvCache(binding: unknown): Promise<{ removed: number }> {
  if (!isKvList(binding)) throw new Error("SERVICE_CACHE binding is not configured");
  const names = (await listKvNames(binding)).filter(key => !key.startsWith(documentVersionPrefix));
  for (const name of names) await binding.delete(name);
  return { removed: names.length };
}

async function listKvNames(binding: KvList): Promise<string[]> {
  const names: string[] = [];
  const seenNames = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    if (cursor !== undefined) {
      if (seenCursors.has(cursor)) {
        throw new Error("SERVICE_CACHE list returned a repeated cursor");
      }
      seenCursors.add(cursor);
    }
    const page = await binding.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const key of page.keys ?? []) {
      if (!key.name) throw new Error("SERVICE_CACHE list returned a key without a name");
      if (seenNames.has(key.name)) continue;
      seenNames.add(key.name);
      names.push(key.name);
    }
    if (page.list_complete) return names;
    if (!page.cursor) throw new Error("SERVICE_CACHE list did not return a cursor");
    cursor = page.cursor;
  }
}

async function clearRedisUrl(url: string, prefix: string): Promise<{ removed: number }> {
  return withRedis("cache", url, (redis) =>
    clearRedisCache(redis as unknown as RedisScan, prefix),
  );
}

async function clearShard(
  modules: NodeClearModules,
  directory: string,
  name: string,
): Promise<number> {
  const entries = await modules.readdir(directory, { withFileTypes: true });
  let removed = 0;
  for (const entry of entries) {
    if (entry.name === cacheShardIndexName) {
      const path = modules.join(directory, entry.name);
      const info = await modules.lstat(path);
      if (!info.isSymbolicLink() && !info.isFile()) {
        throw new Error(`Cache file is not a file: ${name}/${entry.name}`);
      }
      await modules.rm(path, { force: true });
      continue;
    }
    if (!cacheFileName.test(entry.name) && !cacheTempName.test(entry.name)) continue;
    const path = modules.join(directory, entry.name);
    const info = await modules.lstat(path);
    if (!info.isSymbolicLink() && !info.isFile()) {
      throw new Error(`Cache file is not a file: ${name}/${entry.name}`);
    }
    await modules.rm(path, { force: true });
    removed += 1;
  }
  if ((await modules.readdirNames(directory)).length === 0) await modules.rmdir(directory);
  return removed;
}

async function loadNodeClearModules(): Promise<NodeClearModules> {
  const [fs, path] = await Promise.all([
    importSpecifier<{
      lstat(path: string): Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }>;
      readdir(path: string, options?: { withFileTypes?: boolean }): Promise<unknown>;
      rm(path: string, options: { force: boolean }): Promise<void>;
      rmdir(path: string): Promise<void>;
    }>("node:fs/promises"),
    importSpecifier<{
      join(...parts: string[]): string;
      resolve(...parts: string[]): string;
    }>("node:path"),
  ]);
  return {
    lstat: fs.lstat,
    readdir: (dir, options) => fs.readdir(dir, options) as Promise<FsEntry[]>,
    readdirNames: (dir) => fs.readdir(dir) as Promise<string[]>,
    rm: fs.rm,
    rmdir: fs.rmdir,
    join: path.join,
    resolve: path.resolve,
  };
}

function importSpecifier<T>(specifier: string): Promise<T> {
  return import(/* @vite-ignore */ specifier) as Promise<T>;
}

function isKvList(value: unknown): value is KvList {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.list === "function" && typeof candidate.delete === "function";
}

function isMissing(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
