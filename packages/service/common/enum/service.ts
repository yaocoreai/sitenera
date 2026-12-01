import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import { enqueueCacheKey, singleflight } from "../cache/service.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database, DatabaseResult } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type {
  EnumCatalog,
  EnumCatalogRecord,
  EnumCatalogWrite,
  EnumItem,
  EnumParent,
  Enums,
  EnumVisibility,
} from "./contracts.ts";

const cacheTtl = 300;

export class EnumValidationError extends Error {}
export class EnumConflictError extends Error {}

export type EnumDependencies = Readonly<{
  cache: Cache;
  database: Database;
}>;

type EnumCatalogRow = Readonly<{
  key: string;
  visibility: EnumVisibility;
  revision: number;
  updated_at: string | null;
}>;

type EnumItemRow = Readonly<{
  key: string;
  code: string;
  label: string;
  parent_key: string | null;
  parent_code: string | null;
  has_children: unknown;
}>;

export function createEnumsService(dependencies: EnumDependencies): Enums {
  const reads = new Map<string, Promise<EnumCatalog | undefined>>();
  return {
    listCatalogs(page, pageSize, filters = {}) {
      return listEnumCatalogs(dependencies.database, page, pageSize, filters);
    },
    async getCatalog(key) {
      const normalized = assertKey(key);
      const db = orm(dependencies.database);
      const row = await db
        .table("enum_catalogs")
        .select("key", "visibility", "revision", "updated_at")
        .where("key", normalized)
        .first<EnumCatalogRow>();
      return row ? toCatalogRecord(row) : undefined;
    },
    async list(key, parent, rootsOnly = false) {
      const catalog = await loadCatalog(dependencies, reads, key);
      if (!catalog) return undefined;
      return presentCatalog(catalog, assertParent(parent), rootsOnly);
    },
    async listPublic(key, parent, rootsOnly = false) {
      const catalog = await loadCatalog(dependencies, reads, key);
      if (!catalog || catalog.visibility !== "public") return undefined;
      return presentCatalog(catalog, assertParent(parent), rootsOnly);
    },
    setCatalog(input) {
      return setEnumCatalog(dependencies, input);
    },
    overview() {
      return readEnumOverview(dependencies.database);
    },
  };
}

async function readEnumOverview(database: Database) {
  const db = orm(database);
  const [catalogs, items] = await database.batch([
    db
      .table("enum_catalogs")
      .project(
        { expression: expr.aggregate("count"), as: "catalogs" },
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
      .statement(),
    db
      .table("enum_records")
      .project(
        { expression: expr.aggregate("count"), as: "items" },
        {
          expression: expr.coalesce(
            expr.aggregate(
              "sum",
              expr.choose(expr.eq(expr.col("status"), "active"), expr.number(1), expr.number(0)),
            ),
            expr.number(0),
          ),
          as: "active_count",
        },
        {
          expression: expr.coalesce(
            expr.aggregate(
              "sum",
              expr.choose(expr.eq(expr.col("status"), "inactive"), expr.number(1), expr.number(0)),
            ),
            expr.number(0),
          ),
          as: "inactive_count",
        },
      )
      .statement(),
  ]);
  const catalog = catalogs?.results?.[0] as {
    catalogs?: unknown;
    private_count?: unknown;
    public_count?: unknown;
  } | undefined;
  const item = items?.results?.[0] as {
    items?: unknown;
    active_count?: unknown;
    inactive_count?: unknown;
  } | undefined;
  if (!catalog || !item) throw new Error("Enum count query did not return a row");
  return Object.freeze({
    catalogs: readTotal(catalog.catalogs),
    private: readTotal(catalog.private_count),
    public: readTotal(catalog.public_count),
    items: readTotal(item.items),
    active: readTotal(item.active_count),
    inactive: readTotal(item.inactive_count),
  });
}

async function listEnumCatalogs(
  database: Database,
  pageInput: number,
  pageSizeInput: number,
  filters: Readonly<{
    key?: string;
    visibility?: EnumVisibility;
  }>,
) {
  const page = positiveInteger(pageInput, "page");
  const pageSize = positiveInteger(pageSizeInput, "pageSize");
  const key = filters.key?.trim();
  const visibility = filters.visibility ? assertVisibility(filters.visibility) : undefined;
  const conditions = [
    key ? "key like ? escape '!'" : undefined,
    visibility ? "visibility = ?" : undefined,
  ].filter((condition): condition is string => Boolean(condition));
  const values = [
    key ? `%${escapeLike(key)}%` : undefined,
    visibility,
  ].filter((value): value is string => value !== undefined);
  const where = conditions.length ? ` where ${conditions.join(" and ")}` : "";
  const db = orm(database);
  const [counted, listed] = await database.batch([
    db
      .table(fromExpression(`enum_catalogs${where}`))
      .selectRaw("count(*) as total")
      .statement(...values),
    db
      .table(fromExpression(`enum_catalogs${where}`))
      .selectRaw("key, visibility, revision, updated_at")
      .orderByRaw("key")
      .limitRaw("?")
      .offsetRaw("?")
      .statement(...values, pageSize, (page - 1) * pageSize),
  ]);
  const total = readTotal((counted?.results?.[0] as { total?: unknown } | undefined)?.total);
  if (!Array.isArray(listed?.results)) throw new Error("Page query did not return items");
  return {
    items: listed.results.map((row) => toCatalogRecord(row as EnumCatalogRow)),
    total,
    page,
    pageSize,
    pageCount: total === 0 ? 0 : Math.ceil(total / pageSize),
  };
}

async function loadCatalog(
  dependencies: EnumDependencies,
  reads: Map<string, Promise<EnumCatalog | undefined>>,
  keyInput: string,
): Promise<EnumCatalog | undefined> {
  const key = assertKey(keyInput);
  const cacheKey = enumCacheKey(key);
  return singleflight(reads, cacheKey, async () => {
    const raw = await dependencies.cache.get(cacheKey);
    const cached = readCachedCatalog(raw);
    if (cached) return cached;
    const catalog = await readCatalog(dependencies.database, key);
    if (!catalog) {
      if (raw !== null) await dependencies.cache.delete(cacheKey);
      return undefined;
    }
    await rememberCatalog(dependencies.cache, cacheKey, catalog);
    return catalog;
  });
}

async function readCatalog(database: Database, key: string): Promise<EnumCatalog | undefined> {
  const db = orm(database);
  const [catalogResult, itemResult] = await database.batch([
    db
      .table("enum_catalogs")
      .select("key", "visibility", "revision", "updated_at")
      .where("key", key)
      .statement(),
    db
      .table("enum_records")
      .as("item")
      .selectRaw(
        "item.key, item.code, item.label, item.parent_key, item.parent_code, exists(select 1 from enum_records child where child.parent_key = item.key and child.parent_code = item.code and child.status = 'active') as has_children",
      )
      .whereRaw("item.key = ? and item.status = ?", key, "active")
      .orderByRaw("item.sort_order, item.code")
      .statement(),
  ]);
  const row = catalogResult?.results?.[0] as EnumCatalogRow | undefined;
  if (!row) return undefined;
  if (!Array.isArray(itemResult?.results)) throw new Error("Enum query did not return items");
  return {
    ...toCatalogRecord(row),
    items: itemResult.results.map((item) => toItem(item as EnumItemRow)),
  };
}

function presentCatalog(catalog: EnumCatalog, parent: EnumParent | undefined, rootsOnly: boolean): EnumCatalog {
  const items = parent
    ? catalog.items.filter((item) => item.parent?.key === parent.key && item.parent?.code === parent.code)
    : rootsOnly
      ? catalog.items.filter((item) => item.parent === undefined)
      : catalog.items;
  return {
    key: catalog.key,
    visibility: catalog.visibility,
    revision: catalog.revision,
    updatedAt: catalog.updatedAt,
    items,
  };
}

async function setEnumCatalog(
  dependencies: EnumDependencies,
  input: EnumCatalogWrite,
): Promise<EnumCatalogRecord> {
  const key = assertKey(input.key);
  const visibility = input.visibility === undefined ? undefined : assertVisibility(input.visibility);
  const expectedRevision = input.expectedRevision;
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    throw new EnumValidationError("Invalid enum catalog revision");
  }
  const db = orm(dependencies.database);
  const existing = await db
    .table("enum_catalogs")
    .select("key", "visibility", "revision", "updated_at")
    .where("key", key)
    .first<EnumCatalogRow>();
  if (!existing) {
    if (expectedRevision !== undefined) throw new EnumConflictError("Enum catalog revision conflict");
    try {
      return await insertCatalog(dependencies, {
        key,
        visibility: visibility ?? "private",
        actor: input.actor ?? "admin",
      });
    } catch (error) {
      if (!isDatabaseConstraintError(error, "unique", "enum_catalogs")) throw error;
      const db = orm(dependencies.database);
      const current = await db
        .table("enum_catalogs")
        .select("key", "visibility", "revision", "updated_at")
        .where("key", key)
        .first<EnumCatalogRow>();
      if (!current) throw error;
      return updateCatalog(dependencies, current, { visibility, actor: input.actor ?? "admin" });
    }
  }
  if (expectedRevision !== undefined && expectedRevision !== Number(existing.revision)) {
    throw new EnumConflictError("Enum catalog revision conflict");
  }
  return updateCatalog(dependencies, existing, { visibility, actor: input.actor ?? "admin" });
}

async function insertCatalog(
  dependencies: EnumDependencies,
  input: Readonly<{ key: string; visibility: EnumVisibility; actor: string }>,
) {
  const now = new Date().toISOString();
  const db = orm(dependencies.database);
  const result = await db
    .table("enum_catalogs")
    .insert({
      key: input.key,
      visibility: input.visibility,
      revision: 1,
      updated_at: now,
      updated_by: input.actor,
    })
    .run();
  if (!wrote(result)) throw new Error("Enum catalog insert did not write a record");
  const record: EnumCatalogRecord = {
    key: input.key,
    visibility: input.visibility,
    revision: 1,
    updatedAt: now,
  };
  await refreshEnumCache(dependencies, input.key);
  return record;
}

async function updateCatalog(
  dependencies: EnumDependencies,
  existing: EnumCatalogRow,
  input: Readonly<{ visibility?: EnumVisibility; actor: string }>,
) {
  const now = new Date().toISOString();
  const db = orm(dependencies.database);
  const result = await db
    .table("enum_catalogs")
    .where("key", existing.key)
    .where("revision", existing.revision)
    .update({
      visibility: input.visibility ?? existing.visibility,
      revision: increment("revision", 1),
      updated_at: now,
      updated_by: input.actor,
    })
    .run();
  if (Number(result.rowsWritten ?? 0) !== 1) throw new EnumConflictError("Enum catalog revision conflict");
  const record: EnumCatalogRecord = {
    key: existing.key,
    visibility: input.visibility ?? existing.visibility,
    revision: Number(existing.revision) + 1,
    updatedAt: now,
  };
  await refreshEnumCache(dependencies, existing.key);
  return record;
}

async function refreshEnumCache(dependencies: EnumDependencies, key: string) {
  const catalog = await readCatalog(dependencies.database, key);
  const cacheKey = enumCacheKey(key);
  await enqueueCacheKey(dependencies.cache, cacheKey, async () => {
    if (!catalog) {
      await dependencies.cache.delete(cacheKey);
      return;
    }
    await dependencies.cache.put(cacheKey, JSON.stringify(catalog), { expirationTtl: cacheTtl });
  });
}

async function rememberCatalog(cache: Cache, key: string, catalog: EnumCatalog) {
  await enqueueCacheKey(cache, key, async () => {
    const current = readCachedJson<EnumCatalog>(await cache.get(key));
    if (current && Number(current.revision) >= catalog.revision) return;
    await cache.put(key, JSON.stringify(catalog), { expirationTtl: cacheTtl });
  });
}

function toCatalogRecord(row: EnumCatalogRow): EnumCatalogRecord {
  return {
    key: row.key,
    visibility: row.visibility,
    revision: Number(row.revision),
    updatedAt: row.updated_at,
  };
}

function toItem(row: EnumItemRow): EnumItem {
  return {
    key: row.key,
    code: row.code,
    label: row.label,
    ...(Number(row.has_children) === 1 ? { hasChildren: true } : {}),
    ...(row.parent_key && row.parent_code
      ? { parent: { key: row.parent_key, code: row.parent_code } }
      : {}),
  };
}

function readCachedCatalog(value: string | null): EnumCatalog | undefined {
  const parsed = readCachedJson<unknown>(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Partial<EnumCatalog>;
  if (typeof record.key !== "string" || !Array.isArray(record.items)) return undefined;
  if (record.items.some((item) => !item || typeof item !== "object" || typeof item.code !== "string" || typeof item.label !== "string")) {
    return undefined;
  }
  return record as EnumCatalog;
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

function wrote(result: DatabaseResult) {
  return Boolean(result.rowsWritten);
}

function enumCacheKey(key: string) {
  return `enums:catalog:${key}`;
}

function assertVisibility(value: string): EnumVisibility {
  if (value !== "private" && value !== "public") {
    throw new EnumValidationError("Invalid enum catalog visibility");
  }
  return value;
}

function assertParent(parent: EnumParent | undefined) {
  if (!parent) return undefined;
  return { key: assertKey(parent.key), code: assertCode(parent.code) };
}

function assertCode(value: string) {
  const result = value.trim();
  if (!result || result.length > 128 || result !== result.toLowerCase()) {
    throw new EnumValidationError("Invalid enum code");
  }
  return result;
}

function assertKey(value: string) {
  const result = value.trim();
  if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(result) || result.length > 64) {
    throw new EnumValidationError("Invalid enum key");
  }
  return result;
}

function escapeLike(value: string) {
  return value.replace(/[!%_]/g, "!$&");
}

function positiveInteger(value: number, name: string) {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

function readTotal(value: unknown) {
  const total = typeof value === "bigint" || typeof value === "string" ? Number(value) : value;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    throw new Error("Page query did not return a total");
  }
  return total;
}
