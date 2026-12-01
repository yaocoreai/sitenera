import { splitSql } from "@platform/database/split-sql.ts";
import { orm } from "@platform/database/builder.ts";
import { migrationPlan } from "./migration.ts";
import { pathToFileURL } from "node:url";
import { compileQuery, prepareCompiledQuery } from "@platform/database/query.ts";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { Database } from "@platform/capability/contracts.ts";
import { errorText, log } from "@platform/log/index.ts";
import { isDatabaseConstraintError } from "@service/common/database/error.ts";
import "@service/app/background-modules.ts";
import { syncBackgroundDefinitions } from "@service/common/schedule/sync.ts";

const migrationFile = /^(\d{4})_([a-z0-9_]+)\.ts$/;
export const migrationHistoryTable = "database_migration_history";

export const migrationHistorySql = `create table if not exists ${migrationHistoryTable} (
  adoption varchar(64) not null, version varchar(4) not null, name varchar(160) not null,
  checksum varchar(64) not null, execution_ms integer not null, applied_at varchar(64) not null,
  primary key (adoption, version)
)`;

export type DatabaseMigration = Readonly<{
  migrate?: (database: Database) => Promise<void | readonly ReturnType<Database["prepare"]>[]>;
  reconciles?: Readonly<{ version: string; from: string; to: string }>;
  consolidated?: true;
  previousChecksums?: readonly string[];
  version: string;
  name: string;
  checksum: string;
  steps: ReturnType<typeof migrationPlan>;
}>;

export type DatabaseSeed = Readonly<{
  key: string;
  checksum: string;
  steps: ReturnType<typeof migrationPlan>;
}>;

export type DatabaseStatus = Readonly<{
  currentVersion: string | null;
  pendingMigrations: readonly string[];
  seedsApplied: number;
  pendingSeeds: readonly string[];
}>;

export async function loadMigrations(root: string): Promise<readonly DatabaseMigration[]> {
  const directory = resolve(root, "database/migrations");
  const entries = await readDirectory(directory);
  assertExpectedEntries(entries, (name) => migrationFile.test(name), [], "migration");
  const names = entries
    .filter((entry) => entry.isFile() && migrationFile.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const migrations = await Promise.all(names.map((name) => readMigration(directory, name)));
  const seen = new Set<string>();
  for (const migration of migrations) {
    if (seen.has(migration.version)) throw new Error(`Duplicate migration version: ${migration.version}`);
    seen.add(migration.version);
  }
  return migrations;
}

export async function loadSeeds(root: string): Promise<readonly DatabaseSeed[]> {
  const directory = resolve(root, "database/seeds");
  const entries = await readDirectory(directory);
  const files = entries.filter((entry) => !entry.isFile() || !/^example_[a-z0-9_]+\.ts$/.test(entry.name));
  assertExpectedEntries(files, (name) => migrationFile.test(name), [], "seed");
  const names = files
    .filter((entry) => entry.isFile() && migrationFile.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const seeds = await Promise.all(names.map((name) => readSeed(directory, name)));
  const seen = new Set<string>();
  for (const seed of seeds) {
    const version = seedVersion(seed.key);
    if (seen.has(version)) throw new Error(`Duplicate seed version: ${version}`);
    seen.add(version);
  }
  return seeds;
}

export async function migrateDatabase(database: Database, root: string) {
  const migrations = await loadMigrations(root);
  if (!migrations.length) return emptyMigrationStatus(database, migrations);
  let tables = await tableNames(database);
  const first = migrations[0]!;
  const applied: string[] = [];
  if (!tables.has("database_migration_records")) {
    if (!isBaselineMigration(first.version)) throw new Error("Initial database migration 0000 is missing");
    if (tables.has("database_migration_lock") || tables.has("database_seed_records") || tables.has(migrationHistoryTable)) {
      throw new Error("Database migration bookkeeping exists but is missing database_migration_records");
    }
    await applyMigration(database, first);
    applied.push(first.version);
    tables = await tableNames(database);
  }
  if (!tables.has("database_migration_lock")) {
    throw new Error("Database migration is required: missing database_migration_lock");
  }
  return withSchemaLock(database, async () => {
    const recorded = await validateRecordedMigrations(database, migrations);
    for (const migration of migrations) {
      const previous = recorded.get(migration.version);
      if (previous !== undefined && migration.previousChecksums?.includes(previous)) {
        await database.prepare("update database_migration_records set checksum = ? where version = ? and checksum = ?")
          .bind(migration.checksum, migration.version, previous).run();
      }
    }
    for (const migration of migrations) {
      if (recorded.has(migration.version)) continue;
      await applyMigration(database, migration);
      applied.push(migration.version);
    }
    await syncBackgroundIfPresent(database);
    const versions = [...(await recordedMigrations(database)).keys()].sort();
    return { currentVersion: versions.at(-1) ?? null, applied, pending: [] as string[] };
  });
}

async function syncBackgroundIfPresent(database: Database) {
  const tables = await tableNames(database);
  if (tables.has("queue_job_definitions") && tables.has("schedule_definitions")) {
    await syncBackgroundDefinitions(database);
  }
}

export async function seedDatabase(database: Database, root: string) {
  const seeds = await loadSeeds(root);
  const tables = await tableNames(database);
  if (seeds.length && !tables.has("database_seed_records")) {
    throw new Error("Database migration is required before seed: missing database_seed_records");
  }
  if (!seeds.length) {
    if (!tables.has("database_seed_records")) return { applied: 0, total: 0 };
    const retire = async () => {
      const recorded = await recordedSeeds(database);
      assertKnownSeeds(recorded, seeds);
      await dropRemovedBaselineSeeds(database, recorded, seeds);
    };
    if (!tables.has("database_migration_lock")) {
      throw new Error("Database migration is required before seed: missing database_migration_lock");
    }
    await withSchemaLock(database, retire);
    return { applied: 0, total: 0 };
  }
  if (!tables.has("database_migration_lock")) {
    throw new Error("Database migration is required before seed: missing database_migration_lock");
  }
  return withSchemaLock(database, async () => {
    const recorded = await recordedSeeds(database);
    assertKnownSeeds(recorded, seeds);
    assertSeedChecksums(recorded, seeds);
    assertSeedOrder(recorded, seeds);
    await dropRemovedBaselineSeeds(database, recorded, seeds);
    await refreshBaselineSeedChecksum(database, recorded, seeds);
    const recordedKeys = new Set(recorded.keys());
    const incrementalAlreadyRecorded = seeds.some((seed) => !isBaselineSeed(seed.key) && recordedKeys.has(seed.key));
    let applied = 0;
    for (const seed of seeds) {
      if (recordedKeys.has(seed.key)) continue;
      if (isBaselineSeed(seed.key)) {
        if (incrementalAlreadyRecorded) {
          await recordSeed(database, seed);
        } else {
          const covered = seeds.filter(
            (item) => !recordedKeys.has(item.key) && !isBaselineSeed(item.key) && seedStatementsCoveredBy(item, seed),
          );
          const appliedAt = new Date().toISOString();
          await executeFile(database, seed, seedRecord(database, seed, appliedAt),
            covered.map((item) => seedRecord(database, item, appliedAt)));
          for (const item of covered) recordedKeys.add(item.key);
          applied += covered.length;
        }
        recordedKeys.add(seed.key);
        applied += 1;
        continue;
      }
      await applySeed(database, seed);
      recordedKeys.add(seed.key);
      applied += 1;
    }
    return { applied, total: seeds.length };
  });
}

export async function databaseStatus(database: Database, root: string): Promise<DatabaseStatus> {
  const migrations = await loadMigrations(root);
  const seeds = await loadSeeds(root);
  const tables = await tableNames(database);
  if (!tables.has("database_migration_records") && !migrations.length && !seeds.length) {
    return { currentVersion: null, pendingMigrations: [], seedsApplied: 0, pendingSeeds: [] };
  }
  const missingBookkeeping = ["database_migration_records", "database_migration_lock", "database_seed_records"].filter(
    (table) => !tables.has(table),
  );
  if (missingBookkeeping.length) {
    throw new Error(`Database migration is required before status: missing ${missingBookkeeping.join(", ")}`);
  }
  const recordedMigrations = await validateRecordedMigrations(database, migrations);
  const recorded = await recordedSeeds(database);
  assertKnownSeeds(recorded, seeds);
  assertSeedChecksums(recorded, seeds);
  assertSeedOrder(recorded, seeds);
  const versions = [...recordedMigrations.keys()].sort();
  return {
    currentVersion: versions.at(-1) ?? null,
    pendingMigrations: migrations.filter((item) => !recordedMigrations.has(item.version)).map((item) => item.version),
    seedsApplied: recorded.size,
    pendingSeeds: seeds.filter((item) => !recorded.has(item.key)).map((item) => item.key),
  };
}

export async function doctorDatabase(
  database: Database,
  root: string,
  expectedTables: readonly Readonly<{ name: string; columns: readonly Readonly<{ name: string }>[] }>[],
  checkIntegrity: boolean,
) {
  const status = await databaseStatus(database, root);
  if (checkIntegrity) {
    const rows = await database.prepare("pragma integrity_check").all<{ integrity_check: string }>();
    if (rows.results?.length !== 1 || rows.results[0]?.integrity_check !== "ok") {
      throw new Error("SQLite integrity check failed");
    }
  }
  const actual = await tableNames(database);
  const missing = expectedTables.filter((table) => !actual.has(table.name)).map((table) => table.name);
  if (missing.length) throw new Error(`Database is missing tables: ${missing.join(", ")}`);
  if (status.pendingMigrations.length) {
    throw new Error(`Database has pending migrations: ${status.pendingMigrations.join(", ")}`);
  }
  if (status.pendingSeeds.length) throw new Error(`Database has pending seeds: ${status.pendingSeeds.join(", ")}`);
  for (let offset = 0; offset < expectedTables.length; offset += 20) {
    const group = expectedTables.slice(offset, offset + 20);
    const queries = group.map((table) => {
      if (!/^[a-z][a-z0-9_]*$/.test(table.name) || !table.columns.length || table.columns.some((column) => !/^[a-z][a-z0-9_]*$/.test(column.name))) {
        throw new TypeError(`Invalid database schema definition: ${table.name}`);
      }
      return orm(database).table(table.name).select(...table.columns.map(c=>c.name)).limit(0);
    });
    try {
      await database.batch(queries.map(query => query.statement()));
    } catch (error) {
      for (let index = 0; index < group.length; index += 1) {
        try { await queries[index]!.get(); }
        catch (tableError) {
          const table = group[index]!;
          for (const column of table.columns) {
            try { await orm(database).table(table.name).select(column.name).limit(0).get(); }
            catch (cause) { throw new Error(`Database schema check failed for ${table.name}.${column.name}`, { cause }); }
          }
          throw new Error(`Database schema check failed for table ${table.name}`, { cause: tableError });
        }
      }
      throw error;
    }
  }
  return { ...status, tables: expectedTables.length, ...(checkIntegrity ? { integrity: "ok" as const } : {}) };
}

async function emptyMigrationStatus(database: Database, migrations: readonly DatabaseMigration[]) {
  const tables = await tableNames(database);
  if (!tables.has("database_migration_records")) {
    return { currentVersion: null, applied: [] as string[], pending: [] as string[] };
  }
  const recorded = await recordedMigrations(database);
  assertKnownMigrations(recorded, migrations);
  const versions = [...recorded.keys()].sort();
  return { currentVersion: versions.at(-1) ?? null, applied: [] as string[], pending: [] as string[] };
}

export async function withDatabaseCommandLock<T>(database: Database, run: () => Promise<T>): Promise<T> {
  const tables = await tableNames(database);
  if (tables.has("database_migration_lock")) return withSchemaLock(database, run);
  if (tables.has("database_migration_records") || tables.has("database_seed_records")) {
    throw new Error("Database command cannot run: missing database_migration_lock");
  }
  return run();
}

async function withSchemaLock<T>(database: Database, run: () => Promise<T>): Promise<T> {
  const owner = randomUUID();
  await acquireLock(database, owner);
  let failure: { error: unknown } | undefined;
  try {
    const { results: owners } = await database.prepare(
      "select owner_id from database_migration_lock where lock_key = 'schema' limit 2",
    ).all<{ owner_id: string }>();
    if (owners.some((row) => row.owner_id !== owner)) throw new Error(lockHeldMessage);
    if (owners.length !== 1) throw new Error(`Could not verify ownership of the database migration lock (owner ${owner})`);
    return await run();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    try {
      await database
        .prepare("delete from database_migration_lock where lock_key = 'schema' and owner_id = ?")
        .bind(owner)
        .run();
    } catch (error) {
      const cleanup = `Could not release the database migration lock (owner ${owner}): ${errorText(error)}`;
      if (failure) {
        throw new AggregateError([failure.error, error], `${errorText(failure.error)}. ${cleanup}`, { cause: failure.error });
      }
      throw new Error(`Database command completed. ${cleanup}`, { cause: error });
    }
  }
}

export async function applyMigration(database: Database, migration: DatabaseMigration) {
  const started = performance.now();
  const appliedAt = new Date().toISOString();
  const record = database.prepare(
    "insert into database_migration_records (version, name, checksum, execution_ms, applied_at) values (?, ?, ?, ?, ?)",
  ).bind(migration.version, migration.name, migration.checksum, 0, appliedAt);
  const prepared = await migration.migrate?.(database);
  const repair = migration.reconciles;
  const updates = repair ? [database.prepare(
    "update database_migration_records set checksum = ? where version = ? and checksum = ?",
  ).bind(repair.to, repair.version, repair.from)] : [];
  await executeFile(database, migration, record, updates, prepared ?? []);
  try {
    await database
      .prepare("update database_migration_records set execution_ms = ? where version = ?")
      .bind(Math.round(performance.now() - started), migration.version)
      .run();
  } catch (error) {
    log.warn({
      module: "database",
      feature: "migration",
      message: `Migration ${migration.version} committed. Could not save its execution time.`,
      error,
    });
  }
}

async function applySeed(database: Database, seed: DatabaseSeed) {
  await executeFile(database, seed, seedRecord(database, seed, new Date().toISOString()));
}

async function recordSeed(database: Database, seed: DatabaseSeed) {
  await seedRecord(database, seed, new Date().toISOString()).run();
}

function seedRecord(database: Database, seed: DatabaseSeed, appliedAt: string) {
  return database
    .prepare("insert into database_seed_records (seed_key, checksum, applied_at) values (?, ?, ?)")
    .bind(seed.key, seed.checksum, appliedAt);
}

async function executeFile(
  database: Database, file: DatabaseSeed | DatabaseMigration,
  record: ReturnType<Database["prepare"]>, extra: readonly ReturnType<Database["prepare"]>[] = [], prepared: readonly ReturnType<Database["prepare"]>[] = [],
) {
  await database.batch([...file.steps.map((step) =>
    typeof step === "string" ? database.prepare(step) : prepareCompiledQuery(database, step)
  ), ...prepared, record, ...extra]);
}

function statementSignatures(seed: DatabaseSeed) {
  return seed.steps.map(step => JSON.stringify(stepSignature(step)));
}

function stepSignature(step: ReturnType<typeof migrationPlan>[number]) {
  if (typeof step === "string") return [step];
  const { sql, values } = compileQuery(step, "sqlite");
  return [sql, values.map(value => value instanceof Uint8Array ? { bytes: Buffer.from(value).toString("base64") } : value)];
}

const ownerReleasedLockExpiry = "9999-12-31T23:59:59.999Z";
const lockHeldMessage = "Database migration lock is held by another executor. If it has exited, check and clear its lock before retrying.";

async function acquireLock(database: Database, owner: string) {
  try {
    await database
      .prepare(
        "insert into database_migration_lock (lock_key, owner_id, expires_at, updated_at) values ('schema', ?, ?, ?)",
      )
      .bind(owner, ownerReleasedLockExpiry, new Date().toISOString())
      .run();
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique", "database_migration_lock")) throw error;
    throw new Error(lockHeldMessage);
  }
}

async function recordedMigrations(database: Database) {
  return recordedMap(database, "database_migration_records", "version", "checksum");
}

async function validateRecordedMigrations(database: Database, migrations: readonly DatabaseMigration[]) {
  const recorded = await recordedMigrations(database);
  if (migrations.length && !recorded.size) {
    throw new Error("Database migration bookkeeping exists without a recorded initial migration");
  }
  assertKnownMigrations(recorded, migrations);
  assertMigrationChecksums(recorded, migrations);
  assertMigrationOrder(recorded, migrations);
  await assertAdoptedBaseline(database, recorded, migrations);
  return recorded;
}

async function recordedSeeds(database: Database) {
  return recordedMap(database, "database_seed_records", "seed_key", "checksum");
}

async function recordedMap(database: Database, table: string, key: string, value: string) {
  const listed = await database.prepare(`select ${key}, ${value} from ${table}`).all<Record<string, unknown>>();
  if (!Array.isArray(listed.results)) throw new Error(`Database query did not return ${table}`);
  const recorded = new Map<string, string>();
  for (const row of listed.results) {
    const identifier = String(row[key]);
    if (recorded.has(identifier)) throw new Error(`Duplicate ${key} in ${table}: ${identifier}`);
    recorded.set(identifier, String(row[value]));
  }
  return recorded;
}

function assertKnownMigrations(recorded: ReadonlyMap<string, string>, migrations: readonly DatabaseMigration[]) {
  const known = new Set(migrations.map((item) => item.version));
  const unknown = [...recorded.keys()].filter((version) => !known.has(version)).sort();
  if (unknown.length) throw new Error(`Database contains unknown migrations: ${unknown.join(", ")}`);
}

const removedReferenceCatalogs = ["locale", "currency", "country-code", "region-code"] as const;

function assertKnownSeeds(recorded: ReadonlyMap<string, string>, seeds: readonly DatabaseSeed[]) {
  const known = new Set(seeds.map((item) => item.key));
  const unknown = [...recorded.keys()].filter((key) => !known.has(key) && !isRemovedBaselineSeed(key, known)).sort();
  if (unknown.length) throw new Error(`Database contains unknown seeds: ${unknown.join(", ")}`);
}

function isRemovedBaselineSeed(key: string, known: ReadonlySet<string>) {
  return key === "database/seeds/0000_initial" && !known.has(key);
}

async function dropRemovedBaselineSeeds(
  database: Database,
  recorded: Map<string, string>,
  seeds: readonly DatabaseSeed[],
) {
  const known = new Set(seeds.map((seed) => seed.key));
  const removed = [...recorded.keys()].filter((key) => isRemovedBaselineSeed(key, known));
  if (!removed.length) return;
  const tables = await tableNames(database);
  const keys = removedReferenceCatalogs.map((key) => `'${key}'`).join(", ");
  const statements = [
    ...(tables.has("enum_records")
      ? [
          database.prepare(`delete from enum_records where parent_key in (${keys})`),
          database.prepare(`delete from enum_records where key in (${keys})`),
        ]
      : []),
    ...(tables.has("enum_catalogs")
      ? [database.prepare(`delete from enum_catalogs where key in (${keys})`)]
      : []),
    ...removed.map((key) => database.prepare("delete from database_seed_records where seed_key = ?").bind(key)),
  ];
  await database.batch(statements);
  for (const key of removed) recorded.delete(key);
}

function assertMigrationChecksums(recorded: ReadonlyMap<string, string>, migrations: readonly DatabaseMigration[]) {
  for (const migration of migrations) {
    if (isBaselineMigration(migration.version)) continue;
    const checksum = recorded.get(migration.version);
    if (checksum !== undefined && checksum !== migration.checksum && !migration.previousChecksums?.includes(checksum)) {
      const repair = migrations.find(item => {
        const spec = item.reconciles;
        return !!spec && item.version > migration.version && !recorded.has(item.version)
          && spec.version === migration.version && spec.from === checksum && spec.to === migration.checksum;
      });
      if (repair) continue;
      throw new Error(`Migration checksum changed: ${migration.version}`);
    }
  }
}

function isBaselineMigration(version: string) {
  return version === "0000";
}

async function assertAdoptedBaseline(database: Database, recorded: ReadonlyMap<string, string>, migrations: readonly DatabaseMigration[]) {
  const baseline = migrations.find(item => isBaselineMigration(item.version));
  if (!baseline || recorded.get(baseline.version) === baseline.checksum) return;
  if (baseline.consolidated) {
    throw new Error("The database must adopt the consolidated baseline before migrating");
  }
  if (!recorded.has(baseline.version)) return;
  if ((await tableNames(database)).has(migrationHistoryTable)) {
    throw new Error("The adopted baseline belongs to a different release");
  }
  throw new Error("Migration checksum changed: 0000");
}

function assertSeedChecksums(recorded: ReadonlyMap<string, string>, seeds: readonly DatabaseSeed[]) {
  for (const seed of seeds) {
    const checksum = recorded.get(seed.key);
    if (checksum === undefined || checksum === seed.checksum) continue;
    if (isBaselineSeed(seed.key) && checksum !== "") continue;
    throw new Error(`Seed checksum changed: ${seed.key}`);
  }
}

async function refreshBaselineSeedChecksum(
  database: Database,
  recorded: ReadonlyMap<string, string>,
  seeds: readonly DatabaseSeed[],
) {
  for (const seed of seeds) {
    if (!isBaselineSeed(seed.key)) continue;
    const checksum = recorded.get(seed.key);
    if (!checksum || checksum === seed.checksum) continue;
    await database
      .prepare("update database_seed_records set checksum = ? where seed_key = ?")
      .bind(seed.checksum, seed.key)
      .run();
  }
}

function isBaselineSeed(key: string) {
  return seedVersion(key) === "0000";
}

function seedVersion(key: string) {
  const version = /^database\/seeds\/(\d{4})_/.exec(key)?.[1];
  if (!version) throw new Error(`Invalid database seed key: ${key}`);
  return version;
}

function seedStatementsCoveredBy(seed: DatabaseSeed, baseline: DatabaseSeed) {
  const available = new Map<string, number>();
  for (const statement of statementSignatures(baseline)) {
    available.set(statement, (available.get(statement) ?? 0) + 1);
  }
  for (const statement of statementSignatures(seed)) {
    const count = available.get(statement) ?? 0;
    if (!count) return false;
    available.set(statement, count - 1);
  }
  return true;
}

function assertMigrationOrder(recorded: ReadonlyMap<string, string>, migrations: readonly DatabaseMigration[]) {
  const latest = [...recorded.keys()].sort().at(-1);
  if (!latest) return;
  const late = migrations.filter((migration) => !recorded.has(migration.version) && migration.version < latest);
  if (late.length) throw new Error(`Database migration is out of order: ${late.map((item) => item.version).join(", ")}`);
}

function assertSeedOrder(recorded: ReadonlyMap<string, string>, seeds: readonly DatabaseSeed[]) {
  const latest = [...recorded.keys()].sort().at(-1);
  if (!latest) return;
  const late = seeds.filter(
    (seed) => !recorded.has(seed.key) && seed.key < latest && !isBaselineSeed(seed.key),
  );
  if (late.length) throw new Error(`Database seed is out of order: ${late.map((item) => item.key).join(", ")}`);
}

async function tableNames(database: Database) {
  const listed = await database
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and substr(name,1,4)<>'_cf_'")
    .all<{ name: string }>();
  if (!Array.isArray(listed.results)) throw new Error("Database query did not return tables");
  return new Set(listed.results.map((row) => row.name));
}

async function readDirectory(directory: string) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissingPath(error)) return [];
    throw error;
  }
  const listed = [];
  for (const entry of entries) {
    try {
      const info = await stat(resolve(directory, entry.name));
      listed.push({
        name: entry.name,
        isDirectory: () => info.isDirectory(),
        isFile: () => info.isFile(),
      });
    } catch (error) {
      if (isMissingPath(error)) throw new Error(`Database file is missing: ${entry.name}`);
      throw error;
    }
  }
  return listed;
}

function assertExpectedEntries(
  entries: readonly { name: string; isDirectory(): boolean; isFile(): boolean }[],
  acceptFile: (name: string) => boolean,
  allowedDirectories: readonly string[],
  label: "migration" | "seed",
) {
  const unexpectedFiles = entries
    .filter((entry) => !entry.isDirectory() && /\.(sql|ts)$/i.test(entry.name) && !acceptFile(entry.name))
    .map((entry) => entry.name);
  if (unexpectedFiles.length) throw new Error(`Unexpected database ${label}: ${unexpectedFiles.join(", ")}`);
  const unexpectedDirectories = entries
    .filter((entry) => entry.isDirectory() && !allowedDirectories.includes(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (unexpectedDirectories.length) {
    throw new Error(`Unexpected database ${label} directory: ${unexpectedDirectories.join(", ")}`);
  }
  const unreadable = entries
    .filter((entry) => acceptFile(entry.name) && !entry.isFile() && !entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (unreadable.length) throw new Error(`Database ${label} is not a file: ${unreadable.join(", ")}`);
}

function isMissingPath(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function readMigration(directory: string, name: string): Promise<DatabaseMigration> {
  const versioned = namedFile(name);
  const path = resolve(directory, name);
  const source = await readFile(path, "utf8");
  const url = pathToFileURL(path);
  url.searchParams.set("version", checksum(source));
  const module = await import(/* @vite-ignore */ url.href);
  if (typeof module.migrate === "function") {
    const previousChecksums = [
      module.previousChecksum,
      ...(Array.isArray(module.previousChecksums) ? module.previousChecksums : []),
    ].filter((value): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
    return {
      ...versioned, steps: [], checksum: checksum(source), migrate: module.migrate,
      ...(module.consolidated === true ? { consolidated: true } : {}),
      ...(module.reconciles ? { reconciles: module.reconciles } : {}),
      ...(previousChecksums.length ? { previousChecksums } : {}),
    };
  }
  const steps = migrationPlan(module.default, (script) => splitSql(script, versioned.version));
  const fingerprint = steps.every(step => typeof step === "string")
    ? steps.join(";\n\n") + ";\n"
    : JSON.stringify(steps.map(stepSignature));
  return { ...versioned, steps, checksum: checksum(fingerprint), ...(module.consolidated === true ? { consolidated: true } : {}) };
}

async function readSeed(directory: string, name: string): Promise<DatabaseSeed> {
  const plan = await readMigration(directory, name);
  if (plan.migrate) throw new Error("Database seeds must use a static command list");
  const key = `database/seeds/${plan.version}_${plan.name}`;
  if (key.length > 160) throw new Error(`Database seed key is too long: ${name}`);
  return { ...plan, key };
}

function namedFile(name: string) {
  const matched = migrationFile.exec(name);
  if (!matched?.[1] || !matched[2]) throw new Error(`Invalid database file name: ${name}`);
  return { version: matched[1], name: matched[2] };
}

function checksum(sql: string) {
  return createHash("sha256").update(sql).digest("hex");
}

export { splitSql };

export function readEnvFile(text: string) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const environment: Record<string, string> = {};
  let index = 0;
  while (index < source.length) {
    index = skipInlineSpace(source, index);
    if (index >= source.length) break;
    if (source[index] === "#" || source[index] === "\n" || source[index] === "\r") {
      index = nextLine(source, index);
      continue;
    }
    if (source.startsWith("export ", index)) index = skipInlineSpace(source, index + 7);
    const keyEnd = readUntil(source, index, (char) => char === "=" || char === "\n" || char === "\r");
    const key = source.slice(index, keyEnd).trim();
    index = keyEnd;
    if (source[index] !== "=" || !key) {
      index = nextLine(source, index);
      continue;
    }
    index = skipInlineSpace(source, index + 1);
    const parsed = readEnvValue(source, index);
    environment[key] = parsed.value;
    index = nextLine(source, parsed.index);
  }
  return environment;
}

function readEnvValue(source: string, index: number) {
  const quote = source[index];
  if (quote === '"' || quote === "'") {
    let value = "";
    index += 1;
    while (index < source.length && source[index] !== quote) {
      if (quote === '"' && source[index] === "\\" && source[index + 1] === "n") {
        value += "\n";
        index += 2;
        continue;
      }
      value += source[index] ?? "";
      index += 1;
    }
    if (source[index] === quote) index += 1;
    return { value, index };
  }
  const end = readUntil(source, index, (char) => char === "#" || char === "\n" || char === "\r");
  return { value: source.slice(index, end).trim(), index: end };
}

function skipInlineSpace(source: string, index: number) {
  while (source[index] === " " || source[index] === "\t") index += 1;
  return index;
}

function readUntil(source: string, index: number, stop: (char: string) => boolean) {
  while (index < source.length && !stop(source[index] ?? "")) index += 1;
  return index;
}

function nextLine(source: string, index: number) {
  while (index < source.length && source[index] !== "\n" && source[index] !== "\r") index += 1;
  if (source[index] === "\r") index += 1;
  if (source[index] === "\n") index += 1;
  return index;
}
