import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { enqueueCacheKey, singleflight } from "../cache/service.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database, DatabaseResult } from "@platform/capability/contracts.ts";
import { DatabaseConstraintError, isDatabaseConstraintError } from "../database/error.ts";
import type {
  Config,
  ConfigMutationPlan,
  ConfigRecord,
  ConfigVisibility,
  ConfigWrite,
} from "./contracts.ts";

const cacheTtl = 300;

export type ConfigDependencies = Readonly<{
  cache: Cache;
  database: Database;
}>;

type ConfigRow = Readonly<{
  key: string;
  value_raw: string;
  encoding: string;
  visibility: ConfigVisibility;
  version: number;
  updated_at: string;
}>;

type ConfigCacheEntry = Readonly<{
  version: number;
  record: ConfigRecord | null;
}>;

type ConfigCountRow = Readonly<{
  records: unknown;
  private_count: unknown;
  public_count: unknown;
}>;

function activeConfigRows(database: Database) {
  return orm(database).table("config_records").whereNull("deleted_at")
    .select("key", "value_raw", "encoding", "visibility", "version", "updated_at");
}

export async function readConfigPrefixPage(database: Database, prefix: string, limit: number, afterKey?: string) {
  const range = keyPrefixRange(prefix);
  let query = activeConfigRows(database).where("key", ">=", range.start).where("key", "<", range.end);
  if (afterKey) query = query.where("key", ">", assertConfigKey(afterKey));
  const rows = await query.orderBy("key").limit(limit).get<ConfigRow>();
  return rows.map(toRecord);
}

export function createConfigService(dependencies: ConfigDependencies): Config {
  const reads = new Map<string, Promise<ConfigRecord | undefined>>();
  return {
    async list(input) {
      const key = input.key ? assertConfigKey(input.key) : undefined;
      const keyPrefix = input.keyPrefix ? keyPrefixRange(input.keyPrefix) : undefined;
      const visibility = input.visibility ? assertVisibility(input.visibility) : undefined;
      let query = activeConfigRows(dependencies.database);
      if (key) query = query.where("key", key);
      if (keyPrefix) query = query.where("key", ">=", keyPrefix.start).where("key", "<", keyPrefix.end);
      if (input.afterKey) query = query.where("key", ">", assertConfigKey(input.afterKey));
      if (visibility) query = query.where("visibility", visibility);
      const page = await query.orderBy("key").paginate<ConfigRow>(input.page, input.pageSize);
      return {
        items: page.items.map(toRecord),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
        pageCount: page.pageCount,
      };
    },
    async overview() {
      const db = orm(dependencies.database);
      const row = await db
        .table("config_records")
        .project(
          { expression: expr.aggregate("count"), as: "records" },
          {
            expression: expr.coalesce(
              expr.aggregate(
                "sum",
                expr.choose(expr.eq(expr.col("visibility"), "private"), expr.number(1), expr.number(0)),
              ),
              expr.number(0),
            ),
            as: "private_count",
          },
          {
            expression: expr.coalesce(
              expr.aggregate(
                "sum",
                expr.choose(expr.eq(expr.col("visibility"), "public"), expr.number(1), expr.number(0)),
              ),
              expr.number(0),
            ),
            as: "public_count",
          },
        )
        .where(expr.isNull(expr.col("deleted_at")))
        .first<ConfigCountRow>();
      if (!row) throw new Error("Config count query did not return a row");
      return Object.freeze({
        records: readCount(row.records),
        private: readCount(row.private_count),
        public: readCount(row.public_count),
      });
    },
    async get(keyInput) {
      return readConfig(dependencies, reads, assertConfigKey(keyInput), false);
    },
    async getMany(keys) {
      return readConfigs(dependencies, keys, false);
    },
    async getPublic(keyInput) {
      const key = assertConfigKey(keyInput);
      if (key.startsWith("payment.driver.")) return undefined;
      return readConfig(dependencies, reads, key, true);
    },
    async getManyPublic(keys) {
      return readConfigs(dependencies, keys, true);
    },
    prepareSet(keyInput, input, actor = "admin", expectedVersion?: number) {
      return prepareConfigSet(dependencies, keyInput, input, actor, expectedVersion);
    },
    async set(keyInput, input, actor = "admin", expectedVersion) {
      try {
        return await commitConfigSet(dependencies, keyInput, input, actor, expectedVersion);
      } catch (error) {
        if (expectedVersion !== undefined || !shouldRetryConfigSet(error)) throw error;
        return commitConfigSet(dependencies, keyInput, input, actor);
      }
    },
    prepareDelete(keyInput, actor = "admin", expectedVersion?: number) {
      return prepareConfigDelete(dependencies, keyInput, actor, expectedVersion);
    },
    prepareLiveGuard(keyInput) {
      const key = assertConfigKey(keyInput);
      const db = orm(dependencies.database);
      return {
        statements: Object.freeze([
          db
            .table("config_records")
            .where("key", key)
            .whereNull("deleted_at")
            .update({ visibility: "stale" })
            .statement(),
        ]),
        async complete() {
          return undefined;
        },
      };
    },
    async delete(keyInput, actor = "admin") {
      const plan = await prepareConfigDelete(dependencies, keyInput, actor);
      const results = await dependencies.database.batch(plan.statements);
      return plan.complete(results);
    },
  };
}

function readCount(value: unknown) {
  const count = typeof value === "bigint" || typeof value === "string" ? Number(value) : value;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    throw new Error("Config count query did not return a total");
  }
  return count;
}

async function commitConfigSet(
  dependencies: ConfigDependencies,
  keyInput: string,
  input: ConfigWrite,
  actor: string,
  expectedVersion?: number,
) {
  const plan = await prepareConfigSet(dependencies, keyInput, input, actor, expectedVersion);
  try {
    const results = await dependencies.database.batch(plan.statements);
    return await plan.complete(results);
  } catch (error) {
    if (isStaleConfigError(error)) throw new Error("Config version is stale");
    throw error;
  }
}

async function readConfigs(
  dependencies: ConfigDependencies,
  keys: readonly string[],
  publicOnly: boolean,
): Promise<readonly (ConfigRecord | undefined)[]> {
  if (keys.length === 0) return [];
  const normalized = keys.map(assertConfigKey);
  const visible = publicOnly ? normalized.map((key) => key.startsWith("payment.driver.") ? undefined : key) : normalized;
  const readable = visible.filter((key): key is string => key !== undefined);
  const loaded = await loadConfigRecords(dependencies, readable, publicOnly);
  return visible.map((key) => key === undefined ? undefined : loaded.get(key));
}

async function loadConfigRecords(
  dependencies: ConfigDependencies,
  keys: readonly string[],
  publicOnly: boolean,
) {
  const unique = [...new Set(keys)];
  const cacheKeys = unique.map((key) => publicOnly ? publicCacheKey(key) : recordCacheKey(key));
  const raws = unique.length ? await dependencies.cache.getMany(cacheKeys) : [];
  const resolved = new Map<string, ConfigRecord | undefined>();
  const misses: string[] = [];
  unique.forEach((key, index) => {
    const cached = readConfigCache(raws[index] ?? null);
    if (cached) {
      resolved.set(key, cached.record ?? undefined);
      return;
    }
    misses.push(key);
  });
  if (misses.length) {
    const rows = await readConfigRows(dependencies.database, misses, publicOnly);
    const byKey = new Map(rows.map((row) => [row.key, row]));
    await Promise.all(misses.map(async (key) => {
      const row = byKey.get(key);
      if (!row) {
        resolved.set(key, undefined);
        return;
      }
      const record = toRecord(row);
      await rememberConfig(dependencies.cache, publicOnly ? publicCacheKey(key) : recordCacheKey(key), record);
      resolved.set(key, record);
    }));
  }
  return resolved;
}

async function readConfigRows(database: Database, keys: readonly string[], publicOnly: boolean) {
  const rows: ConfigRow[] = [];
  const chunkSize = 80;
  for (let offset = 0; offset < keys.length; offset += chunkSize) {
    const chunk = keys.slice(offset, offset + chunkSize);
    const query = orm(database)
      .table("config_records")
      .select("key", "value_raw", "encoding", "visibility", "version", "updated_at")
      .whereIn("key", chunk)
      .whereNull("deleted_at");
    const found = await (publicOnly ? query.where("visibility", "public") : query).getResult<ConfigRow>();
    rows.push(...found.results);
  }
  return rows;
}

async function readConfig(
  dependencies: ConfigDependencies,
  reads: Map<string, Promise<ConfigRecord | undefined>>,
  key: string,
  publicOnly: boolean,
): Promise<ConfigRecord | undefined> {
  const cacheKey = publicOnly ? publicCacheKey(key) : recordCacheKey(key);
  return singleflight(reads, cacheKey, () => loadConfig(dependencies, key, publicOnly, cacheKey));
}

async function loadConfig(
  dependencies: ConfigDependencies,
  key: string,
  publicOnly: boolean,
  cacheKey: string,
): Promise<ConfigRecord | undefined> {
  const raw = await dependencies.cache.get(cacheKey);
  const cached = readConfigCache(raw);
  if (cached) return cached.record ?? undefined;
  const query = orm(dependencies.database)
    .table("config_records")
    .select("key", "value_raw", "encoding", "visibility", "version", "updated_at")
    .where("key", key)
    .whereNull("deleted_at");
  const row = await (publicOnly ? query.where("visibility", "public") : query).first<ConfigRow>();
  if (!row) return undefined;
  const record = toRecord(row);
  await rememberConfig(dependencies.cache, cacheKey, record);
  return record;
}

async function prepareConfigSet(
  dependencies: ConfigDependencies,
  keyInput: string,
  input: ConfigWrite,
  actor: string,
  expectedVersion?: number,
): Promise<ConfigMutationPlan<ConfigRecord>> {
  const database = dependencies.database;
  const key = assertConfigKey(keyInput);
  const raw = JSON.stringify(input.value);
  const requestedVisibility = input.visibility === undefined ? undefined : assertVisibility(input.visibility);
  const visibility = key.startsWith("payment.driver.") ? "private" : requestedVisibility;
  if (raw === undefined) throw new Error("Invalid config value");
  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
    throw new Error("Invalid config value");
  }
  const storedVisibility = visibility ?? "private";
  const now = new Date().toISOString();
  const db = orm(database);
  const current = expectedVersion === undefined || expectedVersion === 0
    ? await db
      .table("config_records")
      .select("version", "deleted_at")
      .where("key", key)
      .first<{ version: number; deleted_at: string | null }>()
    : undefined;
  if (expectedVersion === 0 && current && current.deleted_at === null) throw new Error("Config version is stale");
  const version = expectedVersion === undefined || expectedVersion === 0
    ? (current ? Number(current.version) : -1)
    : expectedVersion;
  const nextVersion = version < 0 ? 1 : version + 1;
  const update = db
    .table("config_records")
    .where(expr.all(expr.eq(expr.col("key"), key), expr.eq(expr.col("version"), version)))
    .update({
      value_raw: raw,
      encoding: "json-row",
      visibility: expr.choose(
        expr.not(expr.isNull(expr.col("deleted_at"))),
        storedVisibility,
        expr.coalesce(visibility ?? null, expr.col("visibility")),
      ),
      version: expr.add(expr.col("version"), expr.number(1)),
      updated_at: now,
      updated_by: actor,
      deleted_at: null,
      deleted_by: null,
    })
    .statement();
  const insert = db
    .table("config_records")
    .insertUsing(
      [
        "id",
        "key",
        "value_raw",
        "encoding",
        "visibility",
        "version",
        "created_at",
        "created_by",
        "updated_at",
        "updated_by",
        "deleted_at",
        "deleted_by",
      ],
      "select ?, ?, ?, 'json-row', ?, 1, ?, ?, ?, ?, null, null from (select 1) as config_guard where not exists (select 1 from config_records where key = ?)",
      crypto.randomUUID(),
      key,
      raw,
      storedVisibility,
      now,
      actor,
      now,
      actor,
      key,
    )
    .statement();
  // Visibility outside the check aborts the batch, so a stale key cannot commit next to another key.
  const rejectStale = db
    .table("config_records")
    .where(
      expr.all(
        expr.eq(expr.col("key"), key),
        expr.not(
          expr.all(
            expr.isNull(expr.col("deleted_at")),
            expr.eq(expr.col("version"), nextVersion),
            expr.eq(expr.col("value_raw"), raw),
          ),
        ),
      ),
    )
    .update({ visibility: "stale" })
    .statement();
  const select = db
    .table("config_records")
    .select("key", "value_raw", "encoding", "visibility", "version", "updated_at")
    .where("key", key)
    .whereNull("deleted_at")
    .statement();
  return Object.freeze({
    statements: Object.freeze([update, insert, rejectStale, select]),
    async complete(results, onCacheError) {
      const row = results[3]?.results?.[0] as ConfigRow | undefined;
      if (!wrote(results[0]) && !wrote(results[1])) throw new Error("Config version is stale");
      if (!row) throw new Error("Config upsert did not return a record");
      const record = toRecord(row);
      await publishConfigCache(writeConfigCache(dependencies.cache, record), onCacheError);
      return record;
    },
  });
}

async function prepareConfigDelete(
  dependencies: ConfigDependencies,
  keyInput: string,
  actor: string,
  expectedVersion?: number,
): Promise<ConfigMutationPlan<boolean>> {
  const key = assertConfigKey(keyInput);
  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
    throw new Error("Invalid config value");
  }
  const now = new Date().toISOString();
  const db = orm(dependencies.database);
  const guard = expectedVersion === undefined ? undefined
    : prepareConfigVersionGuard(dependencies.database, key, expectedVersion);
  const statement = db
    .table("config_records")
    .where("key", key)
    .whereNull("deleted_at")
    .update({
      version: increment("version", 1),
      updated_at: now,
      updated_by: actor,
      deleted_at: now,
      deleted_by: actor,
    })
    .statement();
  const select = db
    .table("config_records")
    .select("version", "encoding", "value_raw")
    .where("key", key)
    .statement();
  const statements = guard ? [guard, statement, select] : [statement, select];
  const deletedAt = guard ? 1 : 0;
  return Object.freeze({
    statements: Object.freeze(statements),
    async complete(results, onCacheError) {
      const row = results[deletedAt + 1]?.results?.[0] as
        | { version?: unknown; encoding?: unknown; value_raw?: unknown }
        | undefined;
      const version = Number(row?.version);
      const cacheWrite = Number.isInteger(version) && version >= 1
        ? writeConfigTombstone(dependencies.cache, key, version)
        : clearConfigCache(dependencies.cache, key);
      await publishConfigCache(cacheWrite, onCacheError);
      return wrote(results[deletedAt]);
    },
  });
}

async function publishConfigCache(write: Promise<void>, onCacheError?: (error: unknown) => void) {
  try {
    await write;
  } catch (error) {
    if (!onCacheError) throw error;
    onCacheError(error);
  }
}

async function writeConfigCache(cache: Cache, record: ConfigRecord) {
  await enqueueCacheKey(cache, record.key, () => persistConfigCache(cache, record));
}

async function persistConfigCache(cache: Cache, record: ConfigRecord) {
  const encoded = JSON.stringify({ version: record.version, record } satisfies ConfigCacheEntry);
  const recordKey = recordCacheKey(record.key);
  const publicKey = publicCacheKey(record.key);
  if (record.visibility === "public") {
    await cache.put(recordKey, encoded, { expirationTtl: cacheTtl });
    await cache.put(publicKey, encoded, { expirationTtl: cacheTtl });
    return;
  }
  await cache.put(publicKey, JSON.stringify({ version: record.version, record: null } satisfies ConfigCacheEntry), {
    expirationTtl: cacheTtl,
  });
  await cache.put(recordKey, encoded, { expirationTtl: cacheTtl });
}

async function writeConfigTombstone(cache: Cache, key: string, version: number) {
  await enqueueCacheKey(cache, key, async () => {
    const encoded = JSON.stringify({ version, record: null } satisfies ConfigCacheEntry);
    const options = { expirationTtl: cacheTtl };
    await cache.put(publicCacheKey(key), encoded, options);
    await cache.put(recordCacheKey(key), encoded, options);
  });
}

async function rememberConfig(cache: Cache, key: string, record: ConfigRecord) {
  await enqueueCacheKey(cache, record.key, async () => {
    const current = readConfigCache(await cache.get(key));
    if (current && current.version >= record.version) return;
    await cache.put(key, JSON.stringify({ version: record.version, record } satisfies ConfigCacheEntry), {
      expirationTtl: cacheTtl,
    });
  });
}

async function clearConfigCache(cache: Cache, key: string) {
  await enqueueCacheKey(cache, key, () =>
    Promise.all([
      cache.delete(recordCacheKey(key)),
      cache.delete(publicCacheKey(key)),
    ]),
  );
}

function toRecord(row: ConfigRow): ConfigRecord {
  return {
    key: row.key,
    encoding: "json-row",
    value: JSON.parse(row.value_raw) as JsonValue,
    visibility: row.visibility,
    version: Number(row.version),
    updatedAt: row.updated_at,
  };
}

function readConfigCache(value: string | null): ConfigCacheEntry | undefined {
  const parsed = readCachedJson<ConfigCacheEntry>(value);
  if (!parsed || !Number.isInteger(parsed.version)) return undefined;
  return parsed;
}

function readCachedJson<T>(value: string | null): T | undefined {
  if (value === null) return undefined;
  try {
    const parsed = JSON.parse(value) as T;
    return parsed ?? undefined;
  } catch {
    return undefined;
  }
}

function wrote(result: DatabaseResult | undefined) {
  return Boolean(result?.rowsWritten);
}

export function prepareConfigVersionGuard(database: Database, key: string, version: number) {
  const stale = version === 0 ? expr.isNull(expr.col("deleted_at"))
    : expr.not(expr.all(expr.isNull(expr.col("deleted_at")), expr.eq(expr.col("version"), version)));
  return orm(database).table("config_records")
    .where(expr.all(expr.eq(expr.col("key"), assertConfigKey(key)), stale))
    .update({ visibility: "stale" }).statement();
}

export function isStaleConfigError(error: unknown) {
  if (error instanceof Error && error.message === "Config version is stale") return true;
  return error instanceof DatabaseConstraintError
    && error.kind === "check"
    && (error.constraint === "config_records_visibility_check" || error.table === "config_records_visibility_check");
}

function shouldRetryConfigSet(error: unknown) {
  return isDatabaseConstraintError(error, "unique", "config_records") || isStaleConfigError(error);
}

export async function forgetConfigRecords(cache: Cache, prefix: string, ...rest: readonly string[]) {
  const keys = await cache.list();
  const targets = [prefix, ...rest].flatMap((item) => [recordCacheKey(item), publicCacheKey(item)]);
  await Promise.all(
    keys
      .filter((key) => targets.some((target) => key === target || key.startsWith(`${target}.`)))
      .map((key) => cache.delete(key)),
  );
}

export async function forgetConfigRecord(cache: Cache, key: string) {
  await Promise.all([cache.delete(recordCacheKey(key)), cache.delete(publicCacheKey(key))]);
}

function recordCacheKey(key: string) {
  return `config:record:${key}`;
}

function publicCacheKey(key: string) {
  return `config:public:${key}`;
}

function assertVisibility(value: string): ConfigVisibility {
  if (value !== "private" && value !== "public") throw new Error("Invalid config visibility");
  return value;
}

function keyPrefixRange(prefix: string) {
  const start = assertConfigKey(prefix);
  const chars = [...start];
  const code = chars[chars.length - 1]?.codePointAt(0);
  if (code === undefined || code >= 0x10ffff) throw new Error("Invalid config key");
  chars[chars.length - 1] = String.fromCodePoint(code + 1);
  return { start, end: chars.join("") };
}

function assertConfigKey(value: string) {
  const result = value.trim();
  if (!result || result.length > 240 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(result)) {
    throw new Error("Invalid config key");
  }
  return result;
}
