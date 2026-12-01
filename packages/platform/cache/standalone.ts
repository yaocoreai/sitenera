import {
  assertCacheKey,
  assertExpirationTtl,
  type Cache,
} from "@platform/cache/contracts.ts";
import { resolveRepositoryPath } from "@platform/environment/repository.ts";

type CacheRecord = Readonly<{
  key?: string;
  value: string;
  expiresAt?: number;
}>;

type CacheDirEntry = {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
};

type Hash = {
  update(value: string): { digest(encoding: "hex"): string };
};

type NodeModules = {
  createHash(algorithm: string): Hash;
  randomUUID(): string;
  mkdir(path: string, options: { recursive: boolean; mode: number }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { force: boolean }): Promise<void>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  readdir?(path: string, options: { withFileTypes: true }): Promise<readonly CacheDirEntry[]>;
  stat?(path: string): Promise<FileStamp>;
  dirname(path: string): string;
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
};

export async function openCache(
  environment: Readonly<Record<string, unknown>>,
): Promise<Cache> {
  const { openConfiguredRedisCache } = await import("./redis.ts");
  const { readAppName } = await import("../redis/key.ts");
  const { readCacheDir, readCacheRedisUrl, readPublicationCacheRedisUrl } = await import("../environment/read.ts");
  const redisUrl = readCacheRedisUrl(environment);
  if (redisUrl) return openConfiguredRedisCache(redisUrl, readAppName(environment), environment);
  readPublicationCacheRedisUrl(environment);
  const modules = await loadNodeModules();
  const configured = readCacheDir(environment);
  const root = resolveRepositoryPath(configured ?? "packages/platform/runtime/cache");
  return createFileCache(root, modules);
}

const memoryCacheLimit = 2048;
const memoryValueLimit = 64 * 1024;
const listReadLimit = 128;

export const cacheShardIndexName = "keys.json";

type FileStamp = Readonly<{
  mtimeMs: number;
  mtimeNs?: bigint;
  ino?: number;
  size?: number;
}>;

type MemoryEntry = Readonly<{
  value: string;
  expiresAt?: number;
  mtimeMs?: number;
  mtimeNs?: bigint;
  ino?: number;
  size?: number;
}>;

type FileCacheState = {
  memory: Map<string, MemoryEntry>;
  readyDirectories: Set<string>;
  revision: number;
  lanes: Map<string, Promise<unknown>>;
  indexLanes: Map<string, Promise<unknown>>;
};

const fileCacheStates = new Map<string, FileCacheState>();

export function forgetFileCache(root: string) {
  const state = fileCacheStates.get(root);
  if (!state) return;
  state.revision += 1;
  state.memory.clear();
  state.readyDirectories.clear();
}

function fileCacheState(root: string): FileCacheState {
  const current = fileCacheStates.get(root);
  if (current) return current;
  const created: FileCacheState = {
    memory: new Map(),
    readyDirectories: new Set(),
    revision: 0,
    lanes: new Map(),
    indexLanes: new Map(),
  };
  fileCacheStates.set(root, created);
  return created;
}

export function createFileCache(root: string, modules: NodeModules): Cache {
  const cacheRoot = modules.resolve(root);
  const state = fileCacheState(cacheRoot);
  const { memory, readyDirectories } = state;
  const remember = (key: string, value: string, expiresAt?: number, stamp?: FileStamp) => {
    if (value.length > memoryValueLimit) {
      memory.delete(key);
      return;
    }
    memory.delete(key);
    memory.set(key, {
      value,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(stamp ? stamp : {}),
    });
    while (memory.size > memoryCacheLimit) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      memory.delete(oldest);
    }
  };
  const readMemory = (key: string): string | null | undefined => {
    const entry = memory.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      memory.delete(key);
      return undefined;
    }
    memory.delete(key);
    memory.set(key, entry);
    return entry.value;
  };
  return {
    readsKeysIndividually: true,
    async get(key) {
      const normalized = assertCacheKey(key);
      if (!modules.stat) {
        const cached = readMemory(normalized);
        if (cached !== undefined) return cached;
      }
      return lane(state, normalized, async () => {
        const located = cacheLocation(modules, cacheRoot, normalized);
        const path = located.path;
        if (modules.stat) {
          const entry = memory.get(normalized);
          if (entry && (entry.expiresAt === undefined || entry.expiresAt > Date.now())) {
            try {
              const fileStat = await modules.stat(path);
              if (entry.mtimeMs !== undefined && sameFileStamp(entry, fileStat)) {
                const cached = readMemory(normalized);
                if (cached !== undefined) return cached;
              }
            } catch (error) {
              if (isNotFound(error)) {
                memory.delete(normalized);
                return null;
              }
            }
          } else if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
            memory.delete(normalized);
          }
        } else {
          const again = readMemory(normalized);
          if (again !== undefined) return again;
        }
        const seen = state.revision;
        const loaded = await loadCacheRecord(modules, path);
        if (loaded.kind === "missing") {
          if (state.revision === seen) memory.delete(normalized);
          return null;
        }
        if (loaded.kind === "invalid" || loaded.kind === "expired") {
          if (state.revision === seen) memory.delete(normalized);
          await modules.rm(path, { force: true });
          await forgetShardKey(state, modules, located.directory, located.name);
          return null;
        }
        if (loaded.kind === "unreadable") return null;
        if (state.revision !== seen) return loaded.value;
        if (modules.stat && !loaded.stable) {
          memory.delete(normalized);
          return loaded.value;
        }
        remember(normalized, loaded.value, loaded.expiresAt, loaded.stamp);
        return loaded.value;
      });
    },
    async getMany(keys) {
      if (keys.length === 0) return [];
      return Promise.all(keys.map((key) => this.get(key)));
    },
    async put(key, value, options) {
      if (typeof value !== "string") throw new Error("Invalid cache value");
      const normalized = assertCacheKey(key);
      const ttl = assertExpirationTtl(options?.expirationTtl);
      return lane(state, normalized, async () => {
        const seen = state.revision;
        const located = cacheLocation(modules, cacheRoot, normalized);
        const path = located.path;
        const temporary = `${path}.${modules.randomUUID()}.tmp`;
        const expiresAt = ttl ? Date.now() + ttl * 1000 : undefined;
        const record: CacheRecord = {
          key: normalized,
          value,
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
        const directory = modules.dirname(path);
        if (!readyDirectories.has(directory)) {
          await modules.mkdir(directory, { recursive: true, mode: 0o700 });
          readyDirectories.add(directory);
        }
        try {
          await modules.writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
          const stamp = modules.stat && value.length <= memoryValueLimit
            ? await modules.stat(temporary).then(fileStamp, () => undefined)
            : undefined;
          await modules.rename(temporary, path);
          if (state.revision !== seen) {
            memory.delete(normalized);
            await modules.rm(path, { force: true });
            await forgetShardKey(state, modules, located.directory, located.name);
            return;
          }
          if (modules.stat && !stamp) memory.delete(normalized);
          else remember(normalized, value, expiresAt, stamp);
          await rememberShardKey(state, modules, located.directory, located.name, normalized, expiresAt);
        } catch (error) {
          await modules.rm(temporary, { force: true }).catch(() => {});
          throw error;
        }
      });
    },
    async delete(key) {
      const normalized = assertCacheKey(key);
      return lane(state, normalized, async () => {
        memory.delete(normalized);
        const located = cacheLocation(modules, cacheRoot, normalized);
        await modules.rm(located.path, { force: true });
        await forgetShardKey(state, modules, located.directory, located.name);
      });
    },
    async list() {
      if (!modules.readdir) throw new Error("Cache list is not configured");
      let shards: readonly CacheDirEntry[];
      try {
        shards = await modules.readdir(cacheRoot, { withFileTypes: true });
      } catch (error) {
        if (isNotFound(error)) return [];
        throw error;
      }
      const shardDirs: { name: string }[] = [];
      for (const shard of shards) {
        if (!/^[0-9a-f]{2}$/.test(shard.name)) continue;
        if (shard.isSymbolicLink()) throw new Error(`Cache directory entry is a link: ${shard.name}`);
        if (!shard.isDirectory()) continue;
        shardDirs.push({ name: shard.name });
      }
      const groups = (await mapLimited(shardDirs, listReadLimit, (shard) => readShardFiles(modules, cacheRoot, shard.name))).flatMap((group) => group ? [group] : []);
      const found = await mapLimited(groups, listReadLimit, (group) => listShardKeys(state, modules, group));
      return [...new Set(found.flat())].sort();
    },
  };
}

async function loadNodeModules(): Promise<NodeModules> {
  const [crypto, fs, path] = await Promise.all([
    importSpecifier<{ createHash(algorithm: string): Hash; randomUUID(): string }>("node:crypto"),
    importSpecifier<{
      mkdir(path: string, options: { recursive: boolean; mode: number }): Promise<void>;
      readFile(path: string, encoding: "utf8"): Promise<string>;
      readdir(path: string, options: { withFileTypes: true }): Promise<readonly CacheDirEntry[]>;
      rename(from: string, to: string): Promise<void>;
      rm(path: string, options: { force: boolean }): Promise<void>;
      writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
      stat(path: string): Promise<FileStamp>;
    }>("node:fs/promises"),
    importSpecifier<{
      dirname(path: string): string;
      join(...parts: string[]): string;
      resolve(...parts: string[]): string;
    }>("node:path"),
  ]);
  return { ...crypto, ...fs, ...path };
}

function importSpecifier<T>(specifier: string): Promise<T> {
  return import(/* @vite-ignore */ specifier) as Promise<T>;
}

function lane<T>(state: FileCacheState, key: string, task: () => Promise<T>): Promise<T> {
  const previous = state.lanes.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  const tracked = run.finally(() => {
    if (state.lanes.get(key) === tracked) state.lanes.delete(key);
  });
  state.lanes.set(key, tracked);
  return run;
}

function cacheLocation(modules: NodeModules, root: string, key: string) {
  const digest = modules.createHash("sha256").update(key).digest("hex");
  const shard = digest.slice(0, 2);
  const name = `${digest}.json`;
  const directory = modules.join(root, shard);
  return { shard, name, directory, path: modules.join(directory, name) };
}

function cachePath(modules: NodeModules, root: string, key: string): string {
  return cacheLocation(modules, root, key).path;
}

type LoadedCacheRecord =
  | { kind: "missing" }
  | { kind: "invalid" }
  | { kind: "expired" }
  | { kind: "unreadable" }
  | { kind: "value"; value: string; key?: string; expiresAt?: number; stamp?: FileStamp; stable: boolean };

function fileStamp(stat: FileStamp): FileStamp {
  return {
    mtimeMs: stat.mtimeMs,
    ...(typeof stat.mtimeNs === "bigint" ? { mtimeNs: stat.mtimeNs } : {}),
    ...(typeof stat.ino === "number" ? { ino: stat.ino } : {}),
    ...(typeof stat.size === "number" ? { size: stat.size } : {}),
  };
}

function sameFileStamp(
  left: MemoryEntry | FileStamp,
  right: FileStamp,
): boolean {
  if (left.mtimeMs === undefined) return false;
  if (left.ino !== undefined && right.ino !== undefined && left.ino !== right.ino) return false;
  if (left.size !== undefined && right.size !== undefined && left.size !== right.size) return false;
  if (left.mtimeNs !== undefined && right.mtimeNs !== undefined) return left.mtimeNs === right.mtimeNs;
  return left.mtimeMs === right.mtimeMs;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await run(item);
    }
  }));
  return results;
}

type ShardIndexEntry = { key?: string; expiresAt?: number; skip?: true };
type ShardIndex = Record<string, ShardIndexEntry>;

function shardLane<T>(state: FileCacheState, directory: string, task: () => Promise<T>): Promise<T> {
  const previous = state.indexLanes.get(directory) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  const tracked = run.finally(() => {
    if (state.indexLanes.get(directory) === tracked) state.indexLanes.delete(directory);
  });
  state.indexLanes.set(directory, tracked);
  return run;
}

async function rememberShardKey(
  state: FileCacheState,
  modules: NodeModules,
  directory: string,
  name: string,
  key: string,
  expiresAt?: number,
) {
  await shardLane(state, directory, async () => {
    const index = await readShardIndex(modules, directory) ?? {};
    const previous = index[name];
    if (!previous && expiresAt === undefined) return;
    if (previous?.key === key && previous.expiresAt === expiresAt) return;
    index[name] = expiresAt === undefined ? { key } : { key, expiresAt };
    await writeShardIndex(modules, directory, index);
  });
}

async function forgetShardKey(state: FileCacheState, modules: NodeModules, directory: string, name: string) {
  await shardLane(state, directory, async () => {
    const index = await readShardIndex(modules, directory);
    if (!index || !Object.hasOwn(index, name)) return;
    delete index[name];
    await writeShardIndex(modules, directory, index);
  });
}

async function readShardFiles(modules: NodeModules, cacheRoot: string, shard: string) {
  const directory = modules.join(cacheRoot, shard);
  let entries: readonly CacheDirEntry[];
  if (!modules.readdir) throw new Error("Cache list is not configured");
  try {
    entries = await modules.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
  const files: { name: string; path: string }[] = [];
  for (const file of entries) {
    if (file.name === cacheShardIndexName) {
      if (file.isSymbolicLink()) throw new Error(`Cache file is a link: ${shard}/${file.name}`);
      continue;
    }
    if (!/^[0-9a-f]{64}\.json$/.test(file.name)) continue;
    if (file.isSymbolicLink()) throw new Error(`Cache file is a link: ${shard}/${file.name}`);
    if (!file.isFile()) continue;
    files.push({ name: file.name, path: modules.join(directory, file.name) });
  }
  if (files.length === 0) return undefined;
  return { name: shard, directory, files };
}

async function listShardKeys(
  state: FileCacheState,
  modules: NodeModules,
  shard: Readonly<{ name: string; directory: string; files: readonly { name: string; path: string }[] }>,
) {
  return shardLane(state, shard.directory, async () => {
    const index = await readShardIndex(modules, shard.directory);
    const next: ShardIndex = {};
    let changed = !index || Object.keys(index).length !== shard.files.length;
    for (const file of shard.files) {
      const entry = index?.[file.name];
      if (validShardIndexEntry(modules, shard.name, file.name, entry)) {
        next[file.name] = entry;
      } else {
        changed = true;
        next[file.name] = await readListedCacheKey(modules, { shard: shard.name, ...file });
      }
    }
    if (changed) await writeShardIndex(modules, shard.directory, next);
    return listedKeys(next, shard.files);
  });
}

function listedKeys(index: ShardIndex, files: readonly { name: string }[]) {
  const now = Date.now();
  const keys: string[] = [];
  for (const file of files) {
    const entry = index[file.name];
    if (!entry || entry.skip || typeof entry.key !== "string") continue;
    if (entry.expiresAt !== undefined && (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= now)) continue;
    keys.push(entry.key);
  }
  return keys;
}

function validShardIndexEntry(
  modules: NodeModules,
  shard: string,
  name: string,
  entry: ShardIndexEntry | undefined,
): entry is ShardIndexEntry {
  if (!entry || typeof entry !== "object") return false;
  if (entry.skip === true) return true;
  if (typeof entry.key !== "string" || entry.key.length === 0 || entry.key.length > 1024) return false;
  if (entry.expiresAt !== undefined && typeof entry.expiresAt !== "number") return false;
  const digest = modules.createHash("sha256").update(entry.key).digest("hex");
  return shard === digest.slice(0, 2) && name === `${digest}.json`;
}

async function readShardIndex(modules: NodeModules, directory: string): Promise<ShardIndex | undefined> {
  let text: string;
  try {
    text = await modules.readFile(modules.join(directory, cacheShardIndexName), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as ShardIndex;
  } catch {
    return undefined;
  }
}

async function writeShardIndex(modules: NodeModules, directory: string, index: ShardIndex) {
  const path = modules.join(directory, cacheShardIndexName);
  const temporary = `${path}.${modules.randomUUID()}.tmp`;
  await modules.writeFile(temporary, JSON.stringify(index), { mode: 0o600 });
  try {
    await modules.rename(temporary, path);
  } catch (error) {
    await modules.rm(temporary, { force: true });
    throw error;
  }
}

async function readListedCacheKey(
  modules: NodeModules,
  file: Readonly<{ shard: string; name: string; path: string }>,
): Promise<ShardIndexEntry> {
  let text: string;
  try {
    text = await modules.readFile(file.path, "utf8");
  } catch {
    return { skip: true };
  }
  let record: CacheRecord;
  try {
    record = JSON.parse(text) as CacheRecord;
  } catch {
    return { skip: true };
  }
  if (!record || typeof record !== "object" || typeof record.value !== "string") return { skip: true };
  if (typeof record.key !== "string" || record.key.length === 0 || record.key.length > 1024) return { skip: true };
  if (record.expiresAt !== undefined && (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt))) {
    return { skip: true };
  }
  const digest = modules.createHash("sha256").update(record.key).digest("hex");
  if (file.shard !== digest.slice(0, 2) || file.name !== `${digest}.json`) return { skip: true };
  return record.expiresAt === undefined ? { key: record.key } : { key: record.key, expiresAt: record.expiresAt };
}

async function loadCacheRecord(modules: NodeModules, path: string): Promise<LoadedCacheRecord> {
  let before: FileStamp | undefined;
  if (modules.stat) {
    try {
      before = fileStamp(await modules.stat(path));
    } catch (error) {
      if (isNotFound(error)) return { kind: "missing" };
      before = undefined;
    }
  }
  let text: string;
  try {
    text = await modules.readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return { kind: "missing" };
    return { kind: "unreadable" };
  }
  let record: CacheRecord;
  try {
    record = JSON.parse(text) as CacheRecord;
  } catch (error) {
    if (isCorruptCache(error)) return { kind: "invalid" };
    return { kind: "unreadable" };
  }
  if (!record || typeof record !== "object" || typeof record.value !== "string") {
    return { kind: "invalid" };
  }
  if (record.expiresAt !== undefined && (!Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now())) {
    return { kind: "expired" };
  }
  const storedKey = typeof record.key === "string" && record.key.length > 0 && record.key.length <= 1024
    ? record.key
    : undefined;
  if (!modules.stat) {
    return {
      kind: "value",
      value: record.value,
      ...(storedKey ? { key: storedKey } : {}),
      expiresAt: record.expiresAt,
      stable: true,
    };
  }
  let after: FileStamp | undefined;
  try {
    after = fileStamp(await modules.stat(path));
  } catch (error) {
    if (isNotFound(error)) return { kind: "missing" };
    after = undefined;
  }
  const stable = before !== undefined && after !== undefined && sameFileStamp(before, after);
  return {
    kind: "value",
    value: record.value,
    ...(storedKey ? { key: storedKey } : {}),
    expiresAt: record.expiresAt,
    ...(stable && after ? { stamp: after } : {}),
    stable,
  };
}

function isCorruptCache(error: unknown): boolean {
  return error instanceof SyntaxError;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

