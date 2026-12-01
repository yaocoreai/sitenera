import { splitSql } from "@platform/database/split-sql.ts";
import { orm } from "@platform/database/builder.ts";
import { basename, dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { openDatabase } from "@platform/database/index.ts";
import { detailText, log } from "@platform/log/index.ts";
import {
  readDatabaseDriver,
  readDatabaseFile,
  readDatabaseUrl,
  readOptionalString,
} from "@platform/environment/read.ts";
import { resolveRemoteOrigin } from "@platform/remote/client.ts";
import { openObjectStorage } from "@platform/storage/index.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { TableDefinition } from "@platform/database/definition.ts";
import type { ObjectStorage } from "@service/common/storage/contracts.ts";
import type { BridgePingResult } from "@platform/remote/contracts.ts";
import {
  hasD1Databases,
  hasR2Buckets,
  loadTargetEnv,
  maintenanceEnvironment,
  openCloudflareProxy,
  readCloudflareConfig,
} from "../maintenance/environment.ts";
import {
  type ResourceIdentities,
  type SelfForeignKey,
  type SyncDirection,
  type SyncEndpoint,
  type SyncEvent,
  type SyncMode,
  type SyncOption,
  type SyncResource,
  type SyncRow,
  type SyncSummary,
  type TableSyncPlan,
  assertDistinctResources,
  assertObjectSizes,
  buildTablePlan,
  diffRows,
  directionLabels,
  endpointParts,
  filesToCopy,
  identityKeys,
  keysetBind,
  keysetComparison,
  missingCopyParents,
  nullableSelfColumns,
  optionLabel,
  orderRowsForDelete,
  orderRowsForInsert,
  primaryKeyColumns,
  rowKey,
  sameMigrationRecords,
  shouldFlushBatch,
  sqlName,
  syncDirection,
  uniqueParks,
  syncObjectByteLimit,
  syncWarnings,
} from "./plan.ts";

export type { SyncEvent, SyncSummary };

export type SyncSession = {
  summary: SyncSummary;
  execute(log?: (event: SyncEvent) => void): Promise<void>;
  verify(log?: (event: SyncEvent) => void): Promise<void>;
  verifySharedFiles(log?: (event: SyncEvent) => void): Promise<void>;
  close(): Promise<void>;
};

type MigrationRecord = { version: string; checksum: string };

type ListedObject = { key: string; size?: number; etag?: string };

type OpenedSide = {
  endpoint: SyncEndpoint;
  origin?: string;
  ping?: BridgePingResult;
  database?: Database;
  databaseNames: readonly string[];
  storage?: ObjectStorage;
  close(): Promise<void>;
};

const pageSize = 200;
const maxStatementParams = 90;
const maxBatchBytes = 200_000;
const maxBatchStatements = 50;

export async function prepareSync(input: {
  root: string;
  source: SyncEndpoint;
  target: SyncEndpoint;
  options: readonly SyncOption[];
  mode: SyncMode;
  tables?: readonly string[];
  verifySharedFiles?: boolean;
  expectedOrigins?: readonly [string, string];
  directCloudflareTarget?: boolean;
  createMissingCmsTables?: boolean;
}): Promise<SyncSession> {
  if (!input.options.length) throw new Error("Choose at least one sync option");
  if (input.tables?.length && !input.options.includes("database")) {
    throw new Error("--tables is only available for database sync");
  }
  syncDirection(input.source, input.target);
  const keys = identityKeys(input.options);
  const sourceEnv = syncEnvironment(input.source, await loadTargetEnv(input.root, endpointParts(input.source).target));
  const targetFile = await loadTargetEnv(input.root, endpointParts(input.target).target);
  const targetEnv = input.directCloudflareTarget ? targetFile : syncEnvironment(input.target, targetFile);
  if (input.expectedOrigins) {
    const [sourceOrigin, targetOrigin] = input.expectedOrigins;
    if (resolveRemoteOrigin(sourceEnv) !== sourceOrigin || resolveRemoteOrigin(targetEnv) !== targetOrigin) {
      throw new Error(`Expected remote origins ${sourceOrigin} and ${targetOrigin}`);
    }
  }
  assertDistinctResources(
    identitiesFor(input.root, input.source, sourceEnv, keys),
    identitiesFor(input.root, input.target, targetEnv, keys),
    keys,
  );
  const openOptions = input.verifySharedFiles ? [...input.options, "files" as const] : input.options;
  const sourceSide = await openSide(input.root, input.source, sourceEnv, openOptions);
  let targetSide: OpenedSide | undefined;
  try {
    targetSide = await openSide(input.root, input.target, targetEnv, openOptions, input.directCloudflareTarget);
    const inspected = await inspect(sourceSide, targetSide, input.options, input.mode, input.tables, input.createMissingCmsTables);
    const direction = syncDirection(input.source, input.target);
    const summary = buildSummary({
      direction,
      mode: input.mode,
      source: input.source,
      target: input.target,
      options: input.options,
      sourceSide,
      targetSide,
      inspected,
    });
    return {
      summary,
      async execute(log = defaultLog) {
        const targetDb = targetSide?.database;
        if (inspected.database && sourceSide.database && targetDb) {
          for (const sql of inspected.database.missingCmsTables.values()) {
            await targetDb.batch(splitSql(sql).map(statement => targetDb.prepare(statement)));
          }
          await syncDatabaseContents(
            sourceSide.database,
            targetDb,
            inspected.database.tables,
            input.mode,
            log,
            input.tables,
          );
        }
        if (input.options.includes("files") && sourceSide.storage && targetSide?.storage) {
          await replaceFiles(sourceSide.storage, targetSide.storage, inspected.files ?? [], input.mode, log);
        }
      },
      async verify(log = defaultLog) {
        const sourceDb = sourceSide.database;
        const targetDb = targetSide?.database;
        const inspectedDb = inspected.database;
        if (sourceDb && targetDb && inspectedDb) {
          const names = new Set(input.tables ?? inspectedDb.plan.copy);
          for (const table of inspectedDb.tables) {
            if (!names.has(table.name)) continue;
            const columns = table.columns.map(column => column.name);
            const primary = primaryKeyColumns(table);
            const [sourceRows, targetRows] = await Promise.all([
              readRows(sourceDb, table.name, columns, primary),
              readRows(targetDb, table.name, columns, primary),
            ]);
            const { inserts, updates, deletes } = diffRows(sourceRows, targetRows, primary, table.columns, "full");
            if (inserts.length || updates.length || deletes.length) {
              throw new Error(`Database differs: ${table.name} (missing ${inserts.length}, changed ${updates.length}, extra ${deletes.length})`);
            }
            log({ event: "sync_verified_table", table: table.name, rows: sourceRows.length });
          }
          if (input.mode === "full" && !input.tables) {
            for (const table of inspectedDb.plan.clearOnly) {
              if (await countRows(targetDb, table)) throw new Error(`Target runtime table is not empty: ${table}`);
            }
          }
        }
      },
      async verifySharedFiles(log = defaultLog) {
        if (input.verifySharedFiles && sourceSide.storage && targetSide?.storage) {
          const [sourceObjects, targetObjects] = await Promise.all([
            listStorageObjects(sourceSide.storage, false),
            listStorageObjects(targetSide.storage, false),
          ]);
          const targetByKey = new Map(targetObjects.map(object => [object.key, object]));
          if (sourceObjects.length !== targetObjects.length || sourceObjects.some(object => {
            const other = targetByKey.get(object.key);
            return !other || object.size === undefined || !object.etag ||
              object.size !== other.size || object.etag.replaceAll('"', '') !== other.etag?.replaceAll('"', '');
          })) throw new Error("Shared storage bindings returned different object inventories");
          log({ event: "sync_verified_shared_files", objects: sourceObjects.length });
        }
      },
      close: () => closeSides(sourceSide, targetSide),
    };
  } catch (error) {
    await closeSides(sourceSide, targetSide).catch(() => undefined);
    throw error;
  }
}

export function syncEnvironment(
  endpoint: SyncEndpoint,
  fileEnv: Readonly<Record<string, string>>,
): Record<string, string> {
  return maintenanceEnvironment(endpoint, fileEnv);
}

export function assertCloudflareSyncConfig(options: readonly SyncOption[], config: string) {
  if (options.includes("database") && !hasD1Databases(config)) {
    throw new Error("D1 database is not configured");
  }
  if (options.includes("files") && !hasR2Buckets(config)) {
    throw new Error("R2 bucket is not configured");
  }
}

export function assertCloudflareSyncBindings(
  options: readonly SyncOption[],
  bindings: { DB?: unknown; STORAGE?: unknown },
) {
  if (options.includes("database") && !bindings.DB) throw new Error("DB binding is not configured");
  if (options.includes("files") && !bindings.STORAGE) throw new Error("STORAGE binding is not configured");
}

export function identitiesFor(
  root: string,
  endpoint: SyncEndpoint,
  env: Readonly<Record<string, string>>,
  keys: readonly SyncResource[],
): ResourceIdentities {
  const identities: ResourceIdentities = {};
  for (const key of keys) identities[key] = resourceIdentity(root, endpoint, env, key);
  return identities;
}

export async function syncDatabaseContents(
  source: Database,
  target: Database,
  tables: readonly TableDefinition[],
  mode: SyncMode,
  log: (event: SyncEvent) => void,
  selected?: readonly string[],
) {
  await assertMigrationsMatch(source, target);
  const plan = buildTablePlan(tables);
  await assertSyncColumns(source, target, tables, selected ?? plan.copy);
  await replaceTables(source, target, tables, plan, mode, log, selected);
}

export function formatSummary(summary: SyncSummary) {
  const lines = [
    `Direction: ${directionLabels[summary.direction]}`,
    `Mode: ${summary.mode === "incremental" ? "Incremental" : "Full"}`,
    `Source: ${summary.source}`,
    `Target: ${summary.target}`,
  ];
  for (const ping of summary.pings) {
    const side = ping.side === "source" ? "Source" : "Target";
    lines.push(`${side} live: ${ping.origin} deployment=${ping.deployment} app=${ping.appName}`);
  }
  lines.push(`Options: ${summary.options.map(optionLabel).join(", ")}`);
  if (summary.selectedTables?.length) lines.push(`Tables: ${summary.selectedTables.join(", ")}`);
  for (const skipped of summary.skippedDatabases) {
    if (!skipped.names.length) continue;
    const side = skipped.side === "source" ? "Source" : "Target";
    lines.push(`${side} skipped databases: ${skipped.names.join(", ")}`);
  }
  lines.push(...summary.warnings);
  if (summary.tables) {
    lines.push("Source rows:");
    for (const table of summary.tables) lines.push(`  ${table.name}: ${table.rows} rows`);
  }
  if (summary.untouched.length) lines.push(`Not synced: ${summary.untouched.join(", ")}`);
  if (summary.clearOnly.length) lines.push(`Clear only: ${summary.clearOnly.join(", ")}`);
  if (summary.fileCount !== undefined) {
    lines.push(summary.mode === "incremental" && summary.fileTotal !== undefined
      ? `Files: ${summary.fileCount} to copy, ${summary.fileTotal - summary.fileCount} unchanged`
      : `Files: ${summary.fileCount}`);
  }
  return lines.join("\n");
}

async function inspect(
  source: OpenedSide,
  target: OpenedSide,
  options: readonly SyncOption[],
  mode: SyncMode,
  selected?: readonly string[],
  createMissingCmsTables?: boolean,
) {
  const database = options.includes("database") && source.database && target.database
    ? await inspectDatabase(source.database, target.database, selected, createMissingCmsTables)
    : undefined;
  const canStreamLargeFiles = targetStreamsLargeObjects(target.storage);
  const listed = options.includes("files") && source.storage
    ? await listStorageObjects(source.storage, !canStreamLargeFiles)
    : undefined;
  const current = listed && mode === "incremental" && target.storage
    ? await listStorageObjects(target.storage, false)
    : [];
  const files = listed ? filesToCopy(listed, current, mode) : undefined;
  return { database, files, ...(listed ? { fileTotal: listed.length } : {}) };
}

async function inspectDatabase(
  source: Database,
  target: Database,
  selected?: readonly string[],
  createMissingCmsTables?: boolean,
) {
  await assertMigrationsMatch(source, target);
  const includeDynamic = !selected || selected.some(name => name.startsWith("cms_entry_"));
  const missingCmsTables = new Map<string, string>();
  const planMissing = createMissingCmsTables
    ? (name: string, sql: string) => { missingCmsTables.set(name, sql); }
    : undefined;
  const dynamic = includeDynamic ? await (await import("./dynamic.ts")).dynamicTables(source, target, planMissing) : [];
  const tables = [...await loadSchema(), ...dynamic];
  const plan = buildTablePlan(tables);
  const names = selected ?? plan.copy;
  for (const name of names) {
    if (!plan.copy.includes(name)) throw new Error(`Sync cannot include table: ${name}`);
  }
  await assertSyncColumns(source, target, tables, names.filter(name => !missingCmsTables.has(name)));
  const counts = [];
  for (const name of names) counts.push({ name, rows: await countRows(source, name) });
  return {
    tables,
    plan,
    counts,
    missingCmsTables,
    limited: !!selected,
    missingParents: selected ? missingCopyParents(selected, tables, plan.copy) : [],
  };
}

async function assertSyncColumns(source: Database, target: Database, tables: readonly TableDefinition[], names: readonly string[]) {
  const byName = new Map(tables.map((table) => [table.name, table]));
  for (const name of names) {
    const table = byName.get(name);
    if (!table) throw new Error(`Missing table definition: ${name}`);
    const qualified = sqlName(name);
    const columns = table.columns.map((column) => `${qualified}.${sqlName(column.name)}`).join(", ");
    for (const [side, database] of [["source", source], ["target", target]] as const) {
      try {
        await database.prepare(`SELECT ${columns} FROM ${qualified} LIMIT 0`).all();
      } catch (error) {
        throw new Error(`Sync schema check failed on ${side} table: ${name}`, { cause: error });
      }
    }
  }
}

function buildSummary(input: {
  direction: SyncDirection;
  mode: SyncMode;
  source: SyncEndpoint;
  target: SyncEndpoint;
  options: readonly SyncOption[];
  sourceSide: OpenedSide;
  targetSide: OpenedSide;
  inspected: Awaited<ReturnType<typeof inspect>>;
}): SyncSummary {
  const warnings = syncWarnings({
    mode: input.mode,
    target: input.target,
    options: input.options,
    tables: input.inspected.database?.counts.map((table) => table.name) ?? [],
    limited: input.inspected.database?.limited === true,
    missingParents: input.inspected.database?.missingParents ?? [],
  });
  const plan = input.inspected.database?.plan;
  return {
    direction: input.direction,
    mode: input.mode,
    source: input.source,
    target: input.target,
    options: input.options,
    pings: [input.sourceSide, input.targetSide].flatMap((side) => {
      if (!side.ping || !side.origin) return [];
      const role = side === input.sourceSide ? "source" : "target";
      return [{
        side: role as "source" | "target",
        origin: side.origin,
        deployment: side.ping.deployment,
        appName: side.ping.appName,
      }];
    }),
    skippedDatabases: [
      { side: "source" as const, names: skippedNames(input.sourceSide.databaseNames) },
      { side: "target" as const, names: skippedNames(input.targetSide.databaseNames) },
    ],
    ...(input.inspected.database ? { tables: input.inspected.database.counts } : {}),
    untouched: plan?.untouched ?? [],
    clearOnly: input.mode === "full" && !input.inspected.database?.limited ? plan?.clearOnly ?? [] : [],
    ...(input.inspected.database?.limited
      ? { selectedTables: input.inspected.database.counts.map((table) => table.name) }
      : {}),
    ...(input.inspected.files ? { fileCount: input.inspected.files.length } : {}),
    ...(input.inspected.fileTotal !== undefined ? { fileTotal: input.inspected.fileTotal } : {}),
    warnings,
  };
}

async function replaceTables(
  source: Database,
  target: Database,
  tables: readonly TableDefinition[],
  plan: TableSyncPlan,
  mode: SyncMode,
  log: (event: SyncEvent) => void,
  selected?: readonly string[],
) {
  const byName = new Map(tables.map((table) => [table.name, table]));
  const names = selected ? plan.insertOrder.filter((name) => selected.includes(name)) : plan.insertOrder;
  const writes: { name: string; inserted: number; updated: number; deletes: SyncRow[] }[] = [];
  for (const name of names) {
    const table = byName.get(name);
    if (!table) throw new Error(`Missing table definition: ${name}`);
    const columns = table.columns.map((column) => column.name);
    const primaryKey = primaryKeyColumns(table);
    const foreignKeys = plan.selfForeignKeys[name] ?? [];
    const [sourceRows, targetRows] = await Promise.all([
      readRows(source, name, columns, primaryKey),
      readRows(target, name, columns, primaryKey),
    ]);
    const diff = diffRows(sourceRows, targetRows, primaryKey, table.columns, mode);
    const removed = new Set(diff.deletes);
    const moved = uniqueParks(
      table,
      primaryKey,
      targetRows,
      [...diff.inserts, ...diff.updates],
      [...diff.updates, ...diff.deletes],
    );
    const removedKeys = new Set(moved.removals.map((row) => rowKey(row, primaryKey)));
    const kept = targetRows.filter((row) => !removed.has(row) && !removedKeys.has(rowKey(row, primaryKey)));
    const replaced = diff.updates.filter((row) => removedKeys.has(rowKey(row, primaryKey)));
    const inserts = [...diff.inserts, ...replaced];
    const updates = diff.updates.filter((row) => !removedKeys.has(rowKey(row, primaryKey)));
    const updateKeys = new Set(updates.map((row) => rowKey(row, primaryKey)));
    const stable = kept.filter((row) => !updateKeys.has(rowKey(row, primaryKey)));
    const ordered = orderRowsForInsert(name, [...updates, ...inserts], foreignKeys, stable);
    if (moved.removals.length && tables.some((other) =>
      other.name !== name && other.foreignKeys?.some((foreignKey) => foreignKey.references.table === name)
    )) {
      throw new Error(`Cannot move unique value before write: ${name}`);
    }
    const rewrites = ordered.length > 0 || moved.parks.length > 0 || moved.removals.length > 0;
    if (rewrites && foreignKeys.length) await nullSelfReferences(target, name, foreignKeys, primaryKey);
    if (moved.removals.length) {
      await deleteRows(target, name, primaryKey, orderRowsForDelete(name, moved.removals, foreignKeys));
    }
    await parkRows(target, name, primaryKey, moved.parks);
    await writeOrderedRows(target, name, columns, primaryKey, ordered, updateKeys);
    if (rewrites && foreignKeys.length) await restoreSelfReferences(target, name, foreignKeys, primaryKey, stable);
    writes.push({
      name,
      inserted: inserts.length - replaced.length,
      updated: updates.length + replaced.length,
      deletes: diff.deletes,
    });
  }
  const deleted = new Map<string, number>();
  if (mode === "full") {
    for (const name of plan.clearOrder) {
      if (selected && !selected.includes(name)) continue;
      const count = await countRows(target, name);
      if (!count) continue;
      await deleteTable(target, name, plan.selfForeignKeys[name] ?? []);
      log({ event: "sync_runtime_cleared", table: name, deleted: count });
    }
    for (const name of plan.deleteOrder) {
      if (!plan.copy.includes(name)) continue;
      const table = byName.get(name);
      const write = writes.find((item) => item.name === name);
      if (!table || !write?.deletes.length) continue;
      const rows = orderRowsForDelete(name, write.deletes, plan.selfForeignKeys[name] ?? []);
      await deleteRows(target, name, primaryKeyColumns(table), rows);
      deleted.set(name, rows.length);
    }
  }
  for (const write of writes) {
    log({
      event: "sync_table",
      table: write.name,
      inserted: write.inserted,
      updated: write.updated,
      deleted: deleted.get(write.name) ?? 0,
    });
  }
}

async function deleteTable(database: Database, table: string, foreignKeys: readonly SelfForeignKey[]) {
  const count = await countRows(database, table);
  const columns = nullableSelfColumns(foreignKeys);
  if (columns.length) {
    const assignments = columns.map((column) => `${sqlName(column)} = NULL`).join(", ");
    await database.prepare(`UPDATE ${sqlName(table)} SET ${assignments}`).run();
  }
  await database.prepare(`DELETE FROM ${sqlName(table)}`).run();
  return count;
}

export async function readRows(
  database: Database,
  table: string,
  columns: readonly string[],
  primaryKey: readonly string[],
) {
  if(!primaryKey.length) throw new Error("Keyset pagination requires a primary key");
  if (table.includes("-") || columns.some(column => column.includes("-"))) {
    const rows: SyncRow[] = [];
    const seen = new Set<string>();
    let last: SyncRow | undefined;
    for (;;) {
      const where = last ? ` WHERE ${keysetComparison(primaryKey)}` : "";
      const query = `SELECT ${columns.map(sqlName).join(", ")} FROM ${sqlName(table)}${where} ORDER BY ${primaryKey.map(sqlName).join(", ")} LIMIT ${pageSize}`;
      const statement = database.prepare(query);
      const page = (await (last ? statement.bind(...keysetBind(last, primaryKey)) : statement).all<SyncRow>()).results;
      for (const row of page) {
        const key = rowKey(row, primaryKey);
        if (seen.has(key)) throw new Error(`Keyset page did not advance: ${table}`);
        seen.add(key);
      }
      rows.push(...page);
      if (page.length < pageSize) return rows;
      last = page[page.length - 1];
      if (!last) throw new Error(`Keyset page did not advance: ${table}`);
    }
  }
  let ordered = orm(database).table(table).select(...columns).limit(pageSize);
  for (const column of primaryKey) ordered = ordered.orderBy(column);
  const rows: SyncRow[] = [];
  const seen = new Set<string>();
  let last: SyncRow | undefined;
  for (;;) {
    const cursor=last;
    const page = await ordered
      .afterKey(cursor ? primaryKey.map(column => ({column, value: cursor[column]})) : undefined).get<SyncRow>();
    for (const row of page) {
      const key = rowKey(row, primaryKey);
      if (seen.has(key)) throw new Error(`Keyset page did not advance: ${table}`);
      seen.add(key);
    }
    rows.push(...page);
    if (page.length < pageSize) return rows;
    const next = page[page.length - 1];
    if (!next || (last && samePrimaryKey(last, next, primaryKey))) {
      throw new Error(`Keyset page did not advance: ${table}`);
    }
    last = next;
  }
}

async function parkRows(
  database: Database,
  table: string,
  primaryKey: readonly string[],
  parks: readonly { primaryKey: SyncRow; assignments: Record<string, string | number | null> }[],
) {
  if (!parks.length) return;
  const writer = createBatchWriter(database);
  for (const park of parks) {
    const names = Object.keys(park.assignments);
    if (!names.length) continue;
    const sql = `UPDATE ${sqlName(table)} SET ${names.map((column) => `${sqlName(column)} = ?`).join(", ")} WHERE ${primaryKey.map((column) => `${sqlName(column)} = ?`).join(" AND ")}`;
    const values = [
      ...names.map((column) => park.assignments[column] ?? null),
      ...primaryKey.map((column) => park.primaryKey[column] ?? null),
    ];
    await writer.push(database.prepare(sql).bind(...values), sql.length + JSON.stringify(values).length);
  }
  await writer.flush();
}

async function nullSelfReferences(
  database: Database,
  table: string,
  foreignKeys: readonly SelfForeignKey[],
  primaryKey: readonly string[],
) {
  const columns = nullableSelfColumns(foreignKeys).filter((column) => !primaryKey.includes(column));
  if (!columns.length) return;
  await database.prepare(`UPDATE ${sqlName(table)} SET ${columns.map((column) => `${sqlName(column)} = NULL`).join(", ")}`).run();
}

async function restoreSelfReferences(
  database: Database,
  table: string,
  foreignKeys: readonly SelfForeignKey[],
  primaryKey: readonly string[],
  rows: readonly SyncRow[],
) {
  const columns = nullableSelfColumns(foreignKeys).filter((column) => !primaryKey.includes(column));
  if (!columns.length) return;
  const sql = `UPDATE ${sqlName(table)} SET ${columns.map((column) => `${sqlName(column)} = ?`).join(", ")} WHERE ${primaryKey.map((column) => `${sqlName(column)} = ?`).join(" AND ")}`;
  const writer = createBatchWriter(database);
  for (const row of rows) {
    if (columns.every((column) => row[column] == null)) continue;
    const values = [
      ...columns.map((column) => row[column] ?? null),
      ...primaryKey.map((column) => row[column] ?? null),
    ];
    await writer.push(database.prepare(sql).bind(...values), sql.length + JSON.stringify(values).length);
  }
  await writer.flush();
}

async function writeOrderedRows(
  database: Database,
  table: string,
  columns: readonly string[],
  primaryKey: readonly string[],
  rows: readonly SyncRow[],
  updates: ReadonlySet<string>,
) {
  if (!rows.length) return;
  if (columns.length > maxStatementParams) throw new Error(`Too many columns: ${table}`);
  const assignments = columns.filter((column) => !primaryKey.includes(column));
  const insertSql = `INSERT INTO ${sqlName(table)} (${columns.map(sqlName).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const updateSql = assignments.length
    ? `UPDATE ${sqlName(table)} SET ${assignments.map((column) => `${sqlName(column)} = ?`).join(", ")} WHERE ${primaryKey.map((column) => `${sqlName(column)} = ?`).join(" AND ")}`
    : undefined;
  const writer = createBatchWriter(database);
  for (const row of rows) {
    if (updates.has(rowKey(row, primaryKey))) {
      if (!updateSql) continue;
      const values = [
        ...assignments.map((column) => row[column] === undefined ? null : row[column]),
        ...primaryKey.map((column) => row[column] === undefined ? null : row[column]),
      ];
      await writer.push(database.prepare(updateSql).bind(...values), updateSql.length + JSON.stringify(values).length);
      continue;
    }
    const values = columns.map((column) => row[column] === undefined ? null : row[column]);
    await writer.push(database.prepare(insertSql).bind(...values), insertSql.length + JSON.stringify(values).length);
  }
  await writer.flush();
}

async function deleteRows(
  database: Database,
  table: string,
  primaryKey: readonly string[],
  rows: readonly SyncRow[],
) {
  if (!rows.length) return;
  const sql = `DELETE FROM ${sqlName(table)} WHERE ${primaryKey.map((column) => `${sqlName(column)} = ?`).join(" AND ")}`;
  const writer = createBatchWriter(database);
  for (const row of rows) {
    const values = primaryKey.map((column) => row[column] === undefined ? null : row[column]);
    await writer.push(database.prepare(sql).bind(...values), sql.length + JSON.stringify(values).length);
  }
  await writer.flush();
}

function createBatchWriter(database: Database) {
  let batch: DatabaseStatement[] = [];
  let bytes = 0;
  return {
    async push(statement: DatabaseStatement, size: number) {
      if (shouldFlushBatch(batch.length, bytes, size, maxBatchStatements, maxBatchBytes)) {
        await database.batch(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(statement);
      bytes += size;
    },
    async flush() {
      if (!batch.length) return;
      await database.batch(batch);
      batch = [];
      bytes = 0;
    },
  };
}

async function assertMigrationsMatch(source: Database, target: Database) {
  const left = await readMigrations(source);
  const right = await readMigrations(target);
  if (!sameMigrationRecords(left, right)) {
    throw new Error("Migration records differ. Run npm run db -- migrate on the behind side before syncing");
  }
}

async function readMigrations(database: Database): Promise<MigrationRecord[]> {
  const result = await database.prepare(
    `SELECT ${sqlName("version")}, ${sqlName("checksum")} FROM ${sqlName("database_migration_records")} ORDER BY ${sqlName("version")}`,
  ).all<MigrationRecord>();
  return result.results.map((row) => ({
    version: String(row.version),
    checksum: String(row.checksum),
  }));
}

async function countRows(database: Database, table: string) {
  const result = await database.prepare(`SELECT COUNT(*) AS ${sqlName("count")} FROM ${sqlName(table)}`).all<{
    count: number | string;
  }>();
  const value = result.results[0]?.count ?? 0;
  const count = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Invalid row count: ${table}`);
  return count;
}

export function closeOpenedStorage(storage: { close?(): void | Promise<void> }) {
  return Promise.resolve(storage.close?.());
}

export async function replaceFiles(
  source: ObjectStorage,
  target: ObjectStorage,
  objects: readonly ListedObject[],
  mode: SyncMode,
  log: (event: SyncEvent) => void,
) {
  let copied = 0;
  for (const object of objects) {
    const loaded = await source.get(object.key);
    if (!loaded?.body) throw new Error(`Object has no body: ${object.key}`);
    if ((object.size !== undefined && loaded.size !== undefined && object.size !== loaded.size) ||
      (object.etag && loaded.etag && object.etag !== loaded.etag)) {
      await loaded.body.cancel().catch(() => undefined);
      throw new Error(`Source object changed during sync: ${object.key}`);
    }
    const expectedSize = loaded.size ?? object.size;
    if ((expectedSize ?? 0) > syncObjectByteLimit && supportsMultipart(target)) {
      await copyMultipart(target, object.key, loaded.body, loaded.contentType, expectedSize);
    } else {
      const bytes = await readObjectBytes(loaded.body, object.key, expectedSize);
      await target.put(object.key, bytes, loaded.contentType ? { contentType: loaded.contentType } : undefined);
    }
    copied += 1;
    if (copied % 20 === 0 && copied !== objects.length) {
      log({ event: "sync_files", copied, total: objects.length, deleted: 0 });
    }
  }
  let deleted = 0;
  if (mode === "full") {
    const wanted = new Set(objects.map((object) => object.key));
    const existing = await listStorageObjects(target, false);
    for (const object of existing) {
      if (wanted.has(object.key)) continue;
      await target.delete(object.key);
      deleted += 1;
    }
  }
  log({ event: "sync_files", copied, total: objects.length, deleted });
}

type MultipartStorage = ObjectStorage & Required<Pick<ObjectStorage, "createMultipart" | "uploadPart" | "completeMultipart" | "abortMultipart">>;

export function targetStreamsLargeObjects(storage: ObjectStorage | undefined) {
  return !!storage && supportsMultipart(storage);
}

function supportsMultipart(storage: ObjectStorage): storage is MultipartStorage {
  return !!(storage.createMultipart && storage.uploadPart && storage.completeMultipart && storage.abortMultipart);
}

async function copyMultipart(target: MultipartStorage, key: string, body: ReadableStream<Uint8Array>, contentType?: string, expectedSize?: number) {
  const partSize = 8 * 1024 * 1024;
  const reader = body.getReader();
  let uploadId: string | undefined;
  try {
    uploadId = (await target.createMultipart(key, contentType ? { contentType } : undefined)).uploadId;
    const parts: { partNumber: number; etag: string }[] = [];
    let buffer = new Uint8Array(partSize);
    let used = 0;
    let total = 0;
    const flush = async () => {
      if (!used) return;
      if (parts.length >= 10_000) throw new Error(`Object has too many parts: ${key}`);
      const partNumber = parts.length + 1;
      const uploaded = await target.uploadPart(key, uploadId!, partNumber, buffer.subarray(0, used));
      parts.push({ partNumber, etag: uploaded.etag });
      buffer = new Uint8Array(partSize);
      used = 0;
    };
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (expectedSize !== undefined && total > expectedSize) throw new Error(`Source object size mismatch: ${key}`);
      let offset = 0;
      while (offset < next.value.byteLength) {
        const length = Math.min(partSize - used, next.value.byteLength - offset);
        buffer.set(next.value.subarray(offset, offset + length), used);
        used += length;
        offset += length;
        if (used === partSize) await flush();
      }
    }
    if (expectedSize !== undefined && total !== expectedSize) throw new Error(`Source object size mismatch: ${key}`);
    await flush();
    if (!parts.length) throw new Error(`Object is unexpectedly empty: ${key}`);
    await target.completeMultipart(key, uploadId, parts);
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (uploadId) await target.abortMultipart(key, uploadId).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function listStorageObjects(storage: Pick<ObjectStorage, "list">, checkSize: boolean) {
  const objects: ListedObject[] = [];
  const seenCursors = new Set<string>();
  const seenKeys = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await storage.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
    let added = 0;
    for (const object of page.objects) {
      if (seenKeys.has(object.key)) continue;
      seenKeys.add(object.key);
      added += 1;
      objects.push({
        key: object.key,
        ...(object.size !== undefined ? { size: object.size } : {}),
        ...(object.etag !== undefined ? { etag: object.etag } : {}),
      });
    }
    if (!page.truncated) break;
    if (!page.cursor || seenCursors.has(page.cursor) || added === 0) {
      throw new Error("Storage list returned a repeated cursor");
    }
    seenCursors.add(page.cursor);
    cursor = page.cursor;
  }
  if (checkSize) assertObjectSizes(objects);
  return objects;
}

async function readObjectBytes(body: ReadableStream<Uint8Array>, key: string, expectedSize?: number) {
  const reader = body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.byteLength;
      if (total > syncObjectByteLimit) throw new Error(`Object exceeds 32MB: ${key}`);
      if (expectedSize !== undefined && total > expectedSize) throw new Error(`Source object size mismatch: ${key}`);
      chunks.push(step.value);
    }
    if (expectedSize !== undefined && total !== expectedSize) throw new Error(`Source object size mismatch: ${key}`);
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
    }
  }
}

export async function withCleanup(run: () => Promise<void>, cleanup: () => Promise<void>) {
  let failure: unknown;
  try {
    await run();
  } catch (error) {
    failure = error;
  }
  try {
    await cleanup();
  } catch (error) {
    failure ??= error;
  }
  if (failure) throw failure;
}

export async function releaseOnFailure<T>(
  closers: Array<() => Promise<void>>,
  open: () => Promise<T>,
): Promise<T> {
  try {
    return await open();
  } catch (error) {
    await closeAll(closers).catch(() => undefined);
    throw error;
  }
}

async function openSide(
  root: string,
  endpoint: SyncEndpoint,
  env: Record<string, string>,
  options: readonly SyncOption[],
  directCloudflare = false,
): Promise<OpenedSide> {
  const closers: Array<() => Promise<void>> = [];
  return releaseOnFailure(closers, () => openSideResources(root, endpoint, env, options, closers, directCloudflare));
}

async function openSideResources(
  root: string,
  endpoint: SyncEndpoint,
  env: Record<string, string>,
  options: readonly SyncOption[],
  closers: Array<() => Promise<void>>,
  directCloudflare: boolean,
): Promise<OpenedSide> {
  const { place, target } = endpointParts(endpoint);
  let runtime: Record<string, unknown> = env;
  if (directCloudflare && (target !== "cloudflare" || place !== "remote")) {
    throw new Error("Direct bindings require a remote Cloudflare endpoint");
  }
  if (target === "cloudflare" && (place === "local" || directCloudflare)) {
    assertCloudflareSyncConfig(options, await readCloudflareConfig(root));
    const proxy = await openCloudflareProxy(root, directCloudflare ? "direct" : "local");
    closers.push(() => proxy.dispose());
    assertCloudflareSyncBindings(options, proxy.env);
    runtime = {
      ...env,
      SERVICE_REMOTE_PROXY: "false",
      DB: proxy.env.DB,
      STORAGE: proxy.env.STORAGE,
    };
  }
  let origin: string | undefined;
  let ping: BridgePingResult | undefined;
  let databaseNames: readonly string[] = [];
  if (place === "remote" && !directCloudflare) {
    origin = resolveRemoteOrigin(runtime);
    const { probeRemoteBridge } = await import("../dev/suite.ts");
    ping = await probeRemoteBridge(runtime);
    databaseNames = ping.databases.filter((name) => name !== "default");
  }
  const deployment = target === "cloudflare" ? "workers" as const : target;
  let database: Database | undefined;
  let storage: ObjectStorage | undefined;
  if (options.includes("database")) {
    const opened = await openDatabase(deployment, runtime);
    database = opened.database;
    if (!ping) databaseNames = opened.databases.names;
    closers.push(async () => {
      await opened.database.close?.();
      await opened.databases.close();
    });
  }
  if (options.includes("files")) {
    const opened = await openObjectStorage(deployment, directCloudflare ? { STORAGE: runtime.STORAGE } : runtime);
    storage = opened;
    if (opened.close) closers.push(() => closeOpenedStorage(opened));
  }
  return {
    endpoint,
    ...(origin ? { origin } : {}),
    ...(ping ? { ping } : {}),
    ...(database ? { database } : {}),
    databaseNames,
    ...(storage ? { storage } : {}),
    close: () => closeAll(closers),
  };
}

async function loadSchema() {
  const schema = await import("../../../../database/schema.ts");
  return schema.applicationDatabaseSchema;
}

function resourceIdentity(
  root: string,
  endpoint: SyncEndpoint,
  env: Readonly<Record<string, string>>,
  key: SyncResource,
) {
  const { place, target } = endpointParts(endpoint);
  if (place === "remote") {
    const origin = resolveRemoteOrigin(env);
    if (!origin) throw new Error("Remote bridge requires REMOTE_SERVICE_ORIGIN or SERVICE_ORIGINS in environment");
    return bridgeIdentity(origin);
  }
  if (target === "cloudflare") {
    if (key === "database") return "d1-local:cloudflare";
    return "r2-local:cloudflare";
  }
  if (key === "database") return databaseIdentity(root, env);
  return filesIdentity(env);
}

function databaseIdentity(root: string, env: Readonly<Record<string, string>>) {
  const driver = readDatabaseDriver(env.DATABASE_DRIVER);
  if (driver === "sqlite") {
    const configured = readDatabaseFile(env);
    const file = configured
      ? resolve(root, configured)
      : resolve(root, "packages/platform/runtime/sqlite/default.sqlite");
    return `sqlite:${comparableSqlitePath(file)}`;
  }
  const url = readDatabaseUrl(env);
  if (!url) throw new Error(`DATABASE_URL is required when DATABASE_DRIVER=${driver}`);
  return urlIdentity(driver, url);
}

function comparableSqlitePath(file: string) {
  const path = canonicalPath(file);
  return process.platform === "darwin" || process.platform === "win32" ? path.toLowerCase() : path;
}

function canonicalPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    const parent = dirname(file);
    if (parent === file) return file;
    return join(canonicalPath(parent), basename(file));
  }
}

function bridgeIdentity(origin: string) {
  const url = new URL(origin);
  const port = url.port ? `:${url.port}` : "";
  return `bridge:${url.protocol}//${comparableHost(url.hostname)}${port}`;
}

function filesIdentity(env: Readonly<Record<string, string>>) {
  const endpoint = readOptionalString(env.S3_ENDPOINT, "S3_ENDPOINT")
    ?? readOptionalString(env.STORAGE_ORIGIN, "STORAGE_ORIGIN")
    ?? "http://127.0.0.1:3002";
  const bucket = readOptionalString(env.S3_BUCKET, "S3_BUCKET") ?? "default";
  return `${urlIdentity("s3", endpoint)}/${bucket}`;
}

const defaultPorts: Record<string, string> = {
  "postgres:": "5432",
  "postgresql:": "5432",
  "mysql:": "3306",
  "http:": "80",
  "https:": "443",
};

function urlIdentity(kind: string, value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${kind} resource address`);
  }
  const protocol = url.protocol === "postgresql:" ? "postgres:" : url.protocol;
  const port = url.port && url.port !== defaultPorts[url.protocol] ? `:${url.port}` : "";
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  const comparablePath = kind === "postgres" ? path.toLowerCase() : path;
  return `${kind}:${protocol}//${comparableHost(url.hostname)}${port}${comparablePath}`;
}

function comparableHost(hostname: string) {
  const bare = hostname.toLowerCase().replace(/\.$/, "");
  const normalized = bare === "localhost" ? "127.0.0.1" : bare;
  if (normalized.startsWith("[") && normalized.endsWith("]")) return normalized;
  return normalized.includes(":") ? `[${normalized}]` : normalized;
}

function samePrimaryKey(left: SyncRow, right: SyncRow, columns: readonly string[]) {
  return columns.every((column) => left[column] === right[column]);
}

function skippedNames(names: readonly string[]) {
  return names.filter((name) => name !== "default");
}

function defaultLog(event: SyncEvent) {
  const { event: feature, ...fields } = event;
  log.info({ module: "sync", feature, message: detailText(fields) });
}

async function closeSides(source: OpenedSide, target: OpenedSide | undefined) {
  const steps = [() => source.close(), () => target?.close() ?? Promise.resolve()];
  let failure: unknown;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

async function closeAll(closers: Array<() => Promise<void>>) {
  let failure: unknown;
  for (const closer of [...closers].reverse()) {
    try {
      await closer();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
