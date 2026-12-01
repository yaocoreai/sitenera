import type { Database } from "@platform/capability/contracts.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { DatabaseSync } from "node:sqlite";
import { applyMigration, loadMigrations } from "../db/run.ts";
import { sameMigrationRecords } from "./plan.ts";

export const migrationLockTable = "database_migration_lock";
export const migrationRecordsTable = "database_migration_records";
export const migrationLockQuery = `select 1 from ${migrationLockTable} limit 1`;
export const migrationRecordsQuery = `select version,checksum from ${migrationRecordsTable} order by version`;

export type CopyMigrationRecord = { version: string; checksum: string };

export async function readCopyMigrationRecords(database: Database) {
  return (await database.prepare(migrationRecordsQuery).all<CopyMigrationRecord>()).results;
}

export function assertCopyMigrationRecords(source: readonly CopyMigrationRecord[], target: readonly CopyMigrationRecord[]) {
  if (!sameMigrationRecords(source, target)) {
    throw new Error("Partial database copy cannot replace different migration records. Rebuild both structure and data together.");
  }
}

export async function rebuildMigrationSchema(root: string, source: Database, model: DatabaseSync) {
  const records = await readCopyMigrationRecords(source);
  const migrations = await loadMigrations(root);
  if (records[0]?.version !== "0000") throw new Error("Source migration baseline 0000 is missing");
  for (const [index, record] of records.entries()) {
    const migration = migrations[index];
    if (migration?.version !== record.version) {
      throw new Error(`Source migration history diverges at ${record.version}`);
    }
    if (migration.checksum !== record.checksum && !migration.previousChecksums?.includes(record.checksum)) {
      throw new Error(`Source migration checksum changed: ${record.version}. Use the matching release or upgrade the source before copying.`);
    }
  }

  const replay = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    for (const migration of migrations.slice(0, records.length)) await applyMigration(replay, migration);
    const definitions = await replay.prepare(
      "select sql from sqlite_schema where sql is not null and substr(name,1,7)<>'sqlite_' order by rowid",
    ).all<{ sql: string }>();
    for (const { sql } of definitions.results) model.exec(sql);
  } finally {
    replay.close();
  }
  return records;
}

