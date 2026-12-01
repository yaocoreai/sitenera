import { assertRedisUrl, readCacheRedisUrl, readPublicationCacheRedisUrl, readRedisUrl, requireRedisUrl } from "@platform/environment/read.ts";
import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import { redisFeatureKey, type RedisFeature } from "@platform/redis/key.ts";
import type { PublicationRedisCache } from "./publication.ts";
import {
  assertCacheKey,
  assertExpirationTtl,
  maximumCacheKeyLength,
  type DocumentCacheValues,
} from "@platform/cache/contracts.ts";

type RedisLocalizedSnapshot = [string | null, string | null, string | null];

type RedisClient = {
  get(key: string): Promise<string | null>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  mset(...pairs: string[]): Promise<unknown>;
  defineCommand?(name: string, options: { numberOfKeys?: number; lua: string }): void;
  updateCacheLease?(key: string, token: string, ttlMs: number, channel: string): Promise<number>;
  subscribe(channel: string): Promise<number>;
  getLocalizedSnapshot?(key: string, generationPrefix: string, maxLocaleLength: number): Promise<RedisLocalizedSnapshot>;
  getVersionedDocument?(...input: readonly (string | number)[]): Promise<[DocumentCacheValues, number, RedisLocalizedSnapshot] | null>;
  getVersionedSnapshot?(...input: readonly (string | number)[]): Promise<[readonly (string | null)[], string | null, string | null]>;
  putCacheValueIfVersionsMatch?(...input: readonly (string | number)[]): Promise<number>;
  compareCacheValues?(...input: readonly (string | number)[]): Promise<readonly number[]>;
  set(key: string, value: string, expiryMode: "EX", ttl: number): Promise<unknown>;
  set(
    key: string,
    value: string,
    expiryMode: "PX" | "EX",
    ttl: number,
    condition: "NX",
  ): Promise<"OK" | null>;
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, condition: "NX"): Promise<"OK" | null>;
  del(key: string): Promise<number>;
  scan(
    cursor: string,
    match: "MATCH",
    pattern: string,
    count: "COUNT",
    size: string,
  ): Promise<[string | number, string[]]>;
  status: string;
  connect(): Promise<void>;
  disconnect(): void;
  on(event: "error" | "ready", listener: () => void): void;
  on(event: "message", listener: (channel: string, message: string) => void): void;
  off(event: "ready" | "end", listener: () => void): void;
  once(event: "ready" | "end" | "close", listener: () => void): void;
  stream?: { ref?: () => void; unref?: () => void };
};

type RedisConstructor = new (
  url: string,
  options: {
    enableOfflineQueue: boolean;
    enableAutoPipelining?: boolean;
    lazyConnect: boolean;
    maxRetriesPerRequest: number;
    connectTimeout: number;
  },
) => RedisClient;

export const redisPoolLimit = 10;
export const redisMultiplexSoftLimit = 8;

// Document snapshots serialize locale first. Other layouts still return the snapshot for the normal lookup.
const readSnapshot = `
local function readSnapshot(snapshot, prefix, maxLocaleLength)
  if not snapshot then return {false, false, false} end
  local locale = snapshot:match('^{"locale":"([A-Za-z0-9%-]+)"')
  if not locale or #locale > maxLocaleLength then return {snapshot, false, false} end
  return {snapshot, locale, redis.call("GET", prefix .. locale:lower())}
end
`;
const localizedSnapshotScript = readSnapshot + `
return readSnapshot(redis.call("GET", KEYS[1]), ARGV[1], tonumber(ARGV[2]))
`;
const versionedDocumentScript = readSnapshot + `
local state = redis.call("MGET", unpack(KEYS))
local mode, documents, locales, html, path, htmlPath = unpack(state)
for index = 2, 6 do
  local generation = state[index]
  if generation and generation ~= "" and not generation:match("^[A-Za-z0-9%-]+$") then return false end
end
local key = ARGV[1]
local generation = documents or ""
if locales and locales ~= "" then
  if generation ~= "" then generation = generation .. " " end
  generation = generation .. "locale=" .. locales
end
if html and html ~= "" then
  if generation ~= "" then generation = generation .. " " end
  generation = generation .. "html=" .. html
end
if path and path ~= "" then
  if generation ~= "" then generation = generation .. " " end
  generation = generation .. "page=" .. path
end
if htmlPath and htmlPath ~= "" then
  if generation ~= "" then generation = generation .. " " end
  generation = generation .. "html-page=" .. htmlPath
end
if generation ~= "" then key = key .. " " .. generation end
key = key .. ARGV[2]
local snapshot
local varied = 0
local limit = tonumber(ARGV[6])
if mode == "opt-in" or mode == "opt-out" or mode == "open" then
  local variedKey = key .. ARGV[7] .. mode .. "|" .. ARGV[3]
  if #variedKey <= limit then snapshot = redis.call("GET", variedKey) end
  if snapshot then varied = 1 end
end
if not snapshot and #key <= limit then snapshot = redis.call("GET", key) end
return {state, varied, readSnapshot(snapshot, ARGV[4], tonumber(ARGV[5]))}
`;
const versionedSnapshotScript = `
local values = redis.call("MGET", unpack(KEYS))
local tokens = {}
for index = tonumber(ARGV[2]) + 1, #KEYS do
  local version = values[index]
  if not version then
    tokens[#tokens + 1] = "-"
  elseif #version <= 64 and (version == "" or version:match("^[A-Za-z0-9_%-]+$")) then
    tokens[#tokens + 1] = "v" .. version
  else
    return {values, false, false}
  end
end
local suffix = table.concat(tokens, ":")
return {values, suffix, redis.call("GET", ARGV[1] .. suffix)}
`;
const putIfVersionsMatchScript = `
local current = redis.call("MGET", unpack(KEYS, 2))
for index, value in ipairs(current) do
  local offset = 2 * index + 1
  if ARGV[offset] == "0" then
    if value then return 0 end
  elseif value ~= ARGV[offset + 1] then
    return 0
  end
end
redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
return 1
`;
const cacheLeaseScript = `
if ARGV[2] ~= "0" then
  if redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2], "NX") then return 1 end
  return 0
end
if redis.call("GET", KEYS[1]) == ARGV[1] then
  local removed = redis.call("DEL", KEYS[1])
  redis.pcall("PUBLISH", ARGV[3], KEYS[1])
  return removed
end
return 0
`;
const compareCacheValuesScript = `
local applied = {}
for index, key in ipairs(KEYS) do
  local offset = (index - 1) * 4
  local current = redis.call("GET", key)
  local present = ARGV[offset + 1] == "1"
  applied[index] = 0
  if (not present and not current) or (present and current == ARGV[offset + 2]) then
    if ARGV[offset + 3] == "1" then
      redis.call("SET", key, ARGV[offset + 4])
    else
      redis.call("DEL", key)
    end
    applied[index] = 1
  end
end
return applied
`;
const clientsWithoutCacheScripts = new WeakSet<RedisClient>();

async function runCacheScript<T>(redis: RedisClient, run: () => Promise<T> | undefined) {
  if (clientsWithoutCacheScripts.has(redis)) return undefined;
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Error) || !/^(?:NOPERM\b|ERR unknown command ['"]eval(?:sha)?['"])/i.test(error.message)) throw error;
    clientsWithoutCacheScripts.add(redis);
    return undefined;
  }
}

type RedisWaiter = {
  resolve(redis: RedisClient): void;
  reject(error: unknown): void;
};

type RedisPool = {
  epoch: symbol;
  idle: RedisClient[];
  leased: Set<RedisClient>;
  multiplexed: Map<RedisClient, number>;
  connecting?: Promise<RedisClient>;
  size: number;
  waiters: RedisWaiter[];
  create: () => Promise<RedisClient>;
};

type LeaseSubscriber = {
  client?: RedisClient;
  subscribed: boolean;
  listeners: Map<string, Set<() => void>>;
};

type RedisConnections = {
  pools: Map<string, RedisPool>;
  leaseSubscribers: Map<string, Map<string, LeaseSubscriber>>;
  retained: boolean;
};

const redisConnectionsKey = Symbol.for("sitenera.node-redis-connections");
const processGlobal = globalThis as typeof globalThis & { [redisConnectionsKey]?: RedisConnections };
const connections = processGlobal[redisConnectionsKey] ??= { pools: new Map(), leaseSubscribers: new Map(), retained: false };
const { pools, leaseSubscribers } = connections;

export function optionalRedisUrl(
  value: unknown,
  label = "CACHE_REDIS_URL",
): string | undefined {
  return readRedisUrl(value, label);
}

export { requireRedisUrl };

export async function prepareRedisCacheConnection(environment: Readonly<Record<string, unknown>>) {
  if (isRemoteProxyEnabled(environment)) return;
  const url = readCacheRedisUrl(environment);
  const publication = readPublicationCacheRedisUrl(environment);
  await Promise.all([url, publication].map(address => address && withRedis("cache", address, async () => undefined)));
}

export function redisCacheEpoch(url: string) {
  return pools.get(url)?.epoch;
}

export async function openConfiguredRedisCache(url: string, appName: string, environment: Readonly<Record<string, unknown>>) {
  const publicationUrl = readPublicationCacheRedisUrl(environment);
  if (!publicationUrl) return openRedisCache(url, appName);
  const [{ splitPublicationCache }, cache, publication] = await Promise.all([
    import("./publication.ts"), openRedisCache(url, appName), openRedisCache(publicationUrl, appName),
  ]);
  return splitPublicationCache(cache, publication);
}

export async function withRedis<T>(
  feature: RedisFeature,
  url: string,
  run: (redis: RedisClient) => Promise<T>,
): Promise<T> {
  const normalized = assertRedisUrl(url);
  const pool = redisPool(feature, normalized);
  let shared = pickMultiplexedClient(pool, redisMultiplexSoftLimit);
  while (!shared && pool.connecting && pool.idle.length === 0) {
    const inflight = pool.connecting;
    try {
      await inflight;
    } catch {
      break;
    }
    shared = pickMultiplexedClient(pool, redisMultiplexSoftLimit);
    if (!shared && pool.connecting === inflight) break;
  }
  if (
    !shared &&
    pool.idle.length === 0 &&
    pool.size >= redisPoolLimit
  ) {
    shared = pickMultiplexedClient(pool, Number.POSITIVE_INFINITY);
  }
  if (shared) {
    pool.multiplexed.set(shared, (pool.multiplexed.get(shared) ?? 1) + 1);
    try {
      return await run(shared);
    } finally {
      releaseMultiplexedClient(feature, normalized, pool, shared);
    }
  }
  const acquiring = acquireRedisClient(feature, normalized);
  pool.connecting = acquiring;
  let redis: RedisClient;
  try {
    redis = await acquiring;
  } finally {
    if (pool.connecting === acquiring) {
      pool.connecting = undefined;
    }
  }
  pool.multiplexed.set(redis, (pool.multiplexed.get(redis) ?? 0) + 1);
  try {
    return await run(redis);
  } finally {
    releaseMultiplexedClient(feature, normalized, pool, redis);
  }
}

function pickMultiplexedClient(
  pool: RedisPool,
  maxLoad = Number.POSITIVE_INFINITY,
): RedisClient | undefined {
  let best: RedisClient | undefined;
  let lowestCount = maxLoad;
  for (const [client, count] of pool.multiplexed.entries()) {
    if (count > 0 && reusableRedisClient(client) && count < lowestCount) {
      best = client;
      lowestCount = count;
    }
  }
  return best;
}

function releaseMultiplexedClient(
  feature: RedisFeature,
  url: string,
  pool: RedisPool,
  redis: RedisClient,
): void {
  const current = pool.multiplexed.get(redis) ?? 0;
  if (current > 1) {
    pool.multiplexed.set(redis, current - 1);
    return;
  }
  pool.multiplexed.delete(redis);
  releaseRedisClient(feature, url, redis);
}

export async function openRedisCache(url: string, appName: string): Promise<PublicationRedisCache> {
  const normalized = assertRedisUrl(url);
  const redisKey = (key: string) => redisFeatureKey(appName, "cache", assertCacheKey(key));
  let leaseChannel: string | undefined;
  const leaseEvents = () => leaseChannel ??= redisFeatureKey(appName, "cache", "lease-events:" + (Number(new URL(normalized).pathname.slice(1)) || 0));
  const readBatchSize = 256;
  const writeBatchSize = 128;
  let bulkWrites = true;
  async function list(prefixes?: readonly string[]) {
    if (prefixes?.length === 0) return [];
    const namespace = redisFeatureKey(appName, "cache", "");
    const prefix = prefixes?.length === 1 ? namespace + prefixes[0] : namespace;
    const pattern = prefix.replace(/[\\*?\[\]]/g, value => "\\" + value) + "*";
    const found = new Set<string>();
    await withRedis("cache", normalized, async redis => {
      let cursor = "0";
      const seen = new Set<string>();
      do {
        if (seen.has(cursor)) throw new Error("Cache list returned a repeated cursor");
        seen.add(cursor);
        const [next, names] = await redis.scan(cursor, "MATCH", pattern, "COUNT", "200");
        cursor = String(next);
        for (const name of names) {
          if (!name.startsWith(namespace)) continue;
          const key = name.slice(namespace.length);
          if (key.length > 0 && key.length <= maximumCacheKeyLength &&
              (!prefixes || prefixes.some(item => key.startsWith(item)))) found.add(key);
        }
      } while (cursor !== "0");
    });
    return [...found].sort();
  }
  return {
    getManyBatchSize: readBatchSize,
    async acquireLease(key, ttlMs) {
      if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error("Invalid cache lease duration");
      const name = redisKey(key);
      const token = crypto.randomUUID();
      const channel = leaseEvents();
      const update = (ttl: number) => withRedis("cache", normalized, redis =>
        runCacheScript(redis, () => redis.updateCacheLease?.(name, token, ttl, channel)));
      const acquired = await update(ttlMs);
      if (acquired === undefined) return undefined;
      if (!acquired) return null;
      return async () => { await update(0); };
    },
    watchLeaseRelease(key, notify) {
      const name = redisKey(key);
      const subscriber = leaseSubscriber(normalized, leaseEvents());
      let listeners = subscriber.listeners.get(name);
      if (!listeners) subscriber.listeners.set(name, listeners = new Set());
      listeners.add(notify);
      return {
        ready: () => subscriber.subscribed && subscriber.client?.status === "ready",
        close() {
          listeners.delete(notify);
          if (!listeners.size && subscriber.listeners.get(name) === listeners) subscriber.listeners.delete(name);
        },
      };
    },
    async get(key) {
      const value = await withRedis("cache", normalized, (redis) => redis.get(redisKey(key)));
      return typeof value === "string" ? value : null;
    },
    async getMany(keys) {
      if (keys.length === 0) return [];
      const names = keys.map((key) => redisKey(key));
      const values: (string | null)[] = [];
      await withRedis("cache", normalized, async (redis) => {
        for (let start = 0; start < names.length; start += readBatchSize) {
          const chunk = names.slice(start, start + readBatchSize);
          const read = await redis.mget(...chunk);
          for (const value of read) values.push(typeof value === "string" ? value : null);
        }
      });
      return values;
    },
    async getWithLocaleGeneration(key, generationPrefix) {
      const name = redisKey(key);
      const prefix = redisKey(generationPrefix);
      return withRedis("cache", normalized, async (redis) => {
        const result = await runCacheScript(redis, () => redis.getLocalizedSnapshot?.(name, prefix, maximumCacheKeyLength - generationPrefix.length));
        if (!result) return undefined;
        const [snapshot, locale, generation] = result;
        return { snapshot, locale, generation };
      });
    },
    async getVersionedDocument(input) {
      const prefix = redisKey(input.documentPrefix);
      const names = input.stateKeys.map(redisKey);
      return withRedis("cache", normalized, async redis => {
        const result = await runCacheScript(redis, () => redis.getVersionedDocument?.(
          ...names, prefix, input.documentSuffix, input.consentToken, redisKey(input.generationPrefix),
          maximumCacheKeyLength - input.generationPrefix.length,
          maximumCacheKeyLength + prefix.length - input.documentPrefix.length, "\n",
        ));
        if (!result) return undefined;
        const [state, varied, [snapshot, locale, generation]] = result;
        return { state, varied: varied === 1, value: { snapshot, locale, generation } };
      });
    },
    async getVersionedSnapshot(keys, versionOffset, keyPrefix) {
      if (!Number.isSafeInteger(versionOffset) || versionOffset < 0 || versionOffset >= keys.length ||
          keyPrefix.length + 66 * (keys.length - versionOffset) > maximumCacheKeyLength) return undefined;
      const names = keys.map(redisKey);
      const prefix = redisKey(keyPrefix);
      return withRedis("cache", normalized, async redis => {
        const result = await runCacheScript(redis, () => redis.getVersionedSnapshot?.(names.length, ...names, prefix, versionOffset));
        if (!result) return undefined;
        const [values, suffix, value] = result;
        return { values, ...(suffix === null ? {} : { snapshot: { key: keyPrefix + suffix, value } }) };
      });
    },
    async putIfVersionsMatch(key, value, versions, expirationTtl) {
      if (!versions.length || versions.length > readBatchSize) return undefined;
      if (typeof value !== "string") throw new Error("Invalid cache value");
      const ttl = assertExpirationTtl(expirationTtl);
      if (ttl === undefined) throw new Error("Missing cache expiration TTL");
      const names = [redisKey(key), ...versions.map(([name]) => redisKey(name))];
      const expected = versions.flatMap(([, version]) => [version === null ? "0" : "1", version ?? ""]);
      return withRedis("cache", normalized, async redis => {
        const result = await runCacheScript(redis, () => redis.putCacheValueIfVersionsMatch?.(names.length, ...names, value, ttl, ...expected));
        return result === undefined ? undefined : result === 1;
      });
    },
    async put(key, value, options) {
      if (typeof value !== "string") throw new Error("Invalid cache value");
      const ttl = assertExpirationTtl(options?.expirationTtl);
      await withRedis("cache", normalized, async (redis) => {
        const name = redisKey(key);
        if (ttl === undefined) await redis.set(name, value);
        else await redis.set(name, value, "EX", ttl);
      });
    },
    async putIfAbsent(key, value, options) {
      if (typeof value !== "string") throw new Error("Invalid cache value");
      const name = redisKey(key);
      const ttl = assertExpirationTtl(options?.expirationTtl);
      return await withRedis("cache", normalized, redis => ttl === undefined ? redis.set(name, value, "NX") : redis.set(name, value, "EX", ttl, "NX")) === "OK";
    },
    async compareAndSwap(changes) {
      if (!changes.length) return [];
      return withRedis("cache", normalized, async redis => {
        const applied: boolean[] = [];
        for (let offset = 0; offset < changes.length; offset += writeBatchSize) {
          const chunk = changes.slice(offset, offset + writeBatchSize);
          const keys = chunk.map(([key]) => redisKey(key));
          const values = chunk.flatMap(([, expected, value]) => [expected === null ? "0" : "1", expected ?? "", value === null ? "0" : "1", value ?? ""]);
          const results = await runCacheScript(redis, () => redis.compareCacheValues?.(keys.length, ...keys, ...values));
          for (let index = 0; index < keys.length; index++) applied.push(results?.[index] === 1);
        }
        return applied;
      });
    },
    async putMany(entries) {
      if (!entries.length) return;
      const records = entries.map(([key, value]) => {
        if (typeof value !== "string") throw new Error("Invalid cache value");
        return [redisKey(key), value] as const;
      });
      await withRedis("cache", normalized, async redis => {
        for (let start = 0; start < records.length; start += writeBatchSize) {
          const chunk = records.slice(start, start + writeBatchSize);
          if (bulkWrites) {
            try {
              await redis.mset(...chunk.flat());
              continue;
            } catch (error) {
              if (!(error instanceof Error) || !/^(?:NOPERM\b|ERR unknown command ['"]mset['"])/i.test(error.message)) throw error;
              bulkWrites = false;
            }
          }
          await Promise.all(chunk.map(([key, value]) => redis.set(key, value)));
        }
      });
    },
    async delete(key) {
      await withRedis("cache", normalized, (redis) => redis.del(redisKey(key)));
    },
    list: () => list(),
    listByPrefix: prefixes => list(prefixes),
  };
}

export async function acquireRedisClient(
  feature: RedisFeature,
  url: string,
  create?: () => Promise<RedisClient>,
): Promise<RedisClient> {
  const pool = redisPool(feature, url);
  if (create) pool.create = create;
  const idle = takeIdleRedisClient(pool);
  if (idle) {
    pool.leased.add(idle);
    holdRedisSocket(idle);
    return idle;
  }
  if (pool.size < redisPoolLimit) {
    pool.size += 1;
    try {
      const redis = await pool.create();
      try {
        await ensureRedisReady(redis);
        if (pools.get(url) !== pool) throw new Error("Redis pool is closed");
        if (feature === "cache") redis.once("close", () => { pool.epoch = Symbol(); });
      } catch (error) {
        redis.disconnect();
        throw error;
      }
      pool.leased.add(redis);
      holdRedisSocket(redis);
      return redis;
    } catch (error) {
      if (pools.get(url) === pool) {
        pool.size -= 1;
        resumeRedisWaiter(feature, url, pool);
      }
      throw error;
    }
  }
  return new Promise((resolve, reject) => {
    pool.waiters.push({ resolve, reject });
  });
}

export function releaseRedisClient(feature: RedisFeature, url: string, redis: RedisClient): void {
  const pool = pools.get(url);
  if (!pool?.leased.delete(redis)) return;
  if (!reusableRedisClient(redis)) {
    pool.size -= 1;
    redis.disconnect();
    resumeRedisWaiter(feature, url, pool);
    return;
  }
  const waiter = pool.waiters.shift();
  if (waiter) {
    pool.leased.add(redis);
    holdRedisSocket(redis);
    waiter.resolve(redis);
    return;
  }
  releaseRedisSocket(redis);
  pool.idle.push(redis);
}

function redisPool(_feature: RedisFeature, url: string): RedisPool {
  let pool = pools.get(url);
  if (!pool) {
    pool = {
      epoch: Symbol(),
      idle: [],
      leased: new Set(),
      multiplexed: new Map(),
      size: 0,
      waiters: [],
      create: () => createRedisClient(url),
    };
    pools.set(url, pool);
    retainRedisPools();
  }
  return pool;
}

function leaseSubscriber(url: string, channel: string): LeaseSubscriber {
  let channels = leaseSubscribers.get(url);
  if (!channels) leaseSubscribers.set(url, channels = new Map());
  const current = channels.get(channel);
  if (current) return current;
  const subscriber: LeaseSubscriber = { subscribed: false, listeners: new Map() };
  channels.set(channel, subscriber);
  retainRedisPools();
  void connectLeaseSubscriber(url, channel, subscriber);
  return subscriber;
}

async function connectLeaseSubscriber(url: string, channel: string, subscriber: LeaseSubscriber) {
  let redis: RedisClient | undefined;
  try {
    redis = await createRedisClient(url);
    if (leaseSubscribers.get(url)?.get(channel) !== subscriber) {
      redis.disconnect();
      return;
    }
    subscriber.client = redis;
    const client = redis;
    client.on("message", (received, key) => {
      if (received !== channel) return;
      for (const notify of subscriber.listeners.get(key) ?? []) notify();
    });
    client.on("ready", () => {
      if (subscriber.subscribed) releaseRedisSocket(client);
    });
    await ensureRedisReady(client);
    await client.subscribe(channel);
    subscriber.subscribed = true;
    releaseRedisSocket(client);
  } catch {
    redis?.disconnect();
  }
}

function retainRedisPools() {
  if (connections.retained) return;
  connections.retained = true;
  retainProcessDatabase({ close: closeRedisPools });
}

function closeRedisPools() {
  connections.retained = false;
  const open = [...pools.values()];
  pools.clear();
  for (const channels of leaseSubscribers.values()) {
    for (const subscriber of channels.values()) subscriber.client?.disconnect();
  }
  leaseSubscribers.clear();
  for (const pool of open) {
    for (const waiter of pool.waiters.splice(0)) {
      waiter.reject(new Error("Redis pool is closed"));
    }
    const clients = new Set<RedisClient>([
      ...pool.idle,
      ...pool.leased,
      ...pool.multiplexed.keys(),
    ]);
    pool.idle.length = 0;
    pool.leased.clear();
    pool.multiplexed.clear();
    pool.size = 0;
    for (const client of clients) client.disconnect();
  }
}

function takeIdleRedisClient(pool: RedisPool): RedisClient | undefined {
  while (pool.idle.length > 0) {
    const redis = pool.idle.pop();
    if (!redis) return undefined;
    if (reusableRedisClient(redis)) return redis;
    pool.size -= 1;
    redis.disconnect();
  }
  return undefined;
}

function resumeRedisWaiter(feature: RedisFeature, url: string, pool: RedisPool): void {
  const waiter = pool.waiters.shift();
  if (waiter) void acquireRedisClient(feature, url).then(waiter.resolve, waiter.reject);
}

function reusableRedisClient(redis: RedisClient): boolean {
  return redis.status === "ready";
}

function holdRedisSocket(redis: RedisClient): void {
  redis.stream?.ref?.();
}

function releaseRedisSocket(redis: RedisClient): void {
  redis.stream?.unref?.();
}

async function ensureRedisReady(redis: RedisClient): Promise<void> {
  if (redis.status === "ready") return;
  if (redis.status === "end" || redis.status === "close") {
    throw new Error("Redis connection ended before it became ready");
  }
  if (redis.status === "wait") {
    await redis.connect();
    return;
  }
  await waitUntilReady(redis);
}

async function createRedisClient(url: string): Promise<RedisClient> {
  const specifier = "ioredis";
  const imported = (await import(/* @vite-ignore */ specifier)) as { default: RedisConstructor };
  const redis = new imported.default(url, {
    enableOfflineQueue: false,
    enableAutoPipelining: true,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
  });
  redis.defineCommand?.("getLocalizedSnapshot", { numberOfKeys: 1, lua: localizedSnapshotScript });
  redis.defineCommand?.("getVersionedDocument", { numberOfKeys: 6, lua: versionedDocumentScript });
  redis.defineCommand?.("getVersionedSnapshot", { lua: versionedSnapshotScript });
  redis.defineCommand?.("putCacheValueIfVersionsMatch", { lua: putIfVersionsMatchScript });
  redis.defineCommand?.("updateCacheLease", { numberOfKeys: 1, lua: cacheLeaseScript });
  redis.defineCommand?.("compareCacheValues", { lua: compareCacheValuesScript });
  redis.on("error", () => undefined);
  return redis;
}

function waitUntilReady(redis: RedisClient): Promise<void> {
  return new Promise((resolve, reject) => {
    const onReady = () => {
      redis.off("ready", onReady);
      redis.off("end", onEnd);
      resolve();
    };
    const onEnd = () => {
      redis.off("ready", onReady);
      redis.off("end", onEnd);
      reject(new Error("Redis connection ended before it became ready"));
    };
    redis.once("ready", onReady);
    redis.once("end", onEnd);
  });
}
