import { sqliteTableDefinitions } from "@platform/database/catalog.ts";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { applicationDatabaseSchema } from "../../../../database/schema.ts";
import { applyMigration, loadMigrations, migrationHistoryTable as archive, migrationHistorySql, splitSql, withDatabaseCommandLock } from "./run.ts";

const manifestName = "rebaseline.json";
const metadata = new Set(["database_migration_records", "database_migration_lock"]);
type Version = { version: string; name: string; checksum: string };
type Dialect = NonNullable<Database["dialect"]>;
type Fingerprint = Record<string, string>;
type SchemaMember = { table_name: string; name: string };
type BaselineMembers = { columns: readonly SchemaMember[]; indexes: readonly SchemaMember[] };
const documentVersionsTable = "document_versions";
const catalogQuery = "select name, type from sqlite_master where type in ('table','view','trigger') and name not like 'sqlite_%'";
type Manifest = {
  format: 1 | 2;
  from: Version[];
  baseline: Version;
  schemas: Partial<Record<Dialect, Fingerprint>>;
  sqliteDocumentVersions?: true;
};

export async function prepareBaseline(root: string, directory: string) {
  const migrations = await loadMigrations(root);
  if (migrations.length < 2) throw new Error("There are no incremental migrations to consolidate");
  const source = migrations.map(({ version, name, checksum }) => ({ version, name, checksum }));
  const schema = renderSqlSchema(applicationDatabaseSchema);
  const steps = splitSql(schema);
  const tables = applicationDatabaseSchema.map(table => table.name);
  const Sqlite = await loadSqliteConstructor();
  const original = createSqliteDatabase(":memory:", Sqlite);
  const fresh = createSqliteDatabase(":memory:", Sqlite);
  let sqlite: Fingerprint;
  const sqliteSql: string[] = [];
  try {
    for (const migration of migrations) await applyMigration(original, migration);
    fresh.execute(schema);
    const documentVersions = migrations.find(item => item.version === "0008" && item.name === documentVersionsTable);
    if (documentVersions?.migrate) {
      const prepared = await documentVersions.migrate({
        ...fresh,
        prepare(sql) {
          sqliteSql.push(sql);
          return fresh.prepare(sql);
        },
      });
      await fresh.batch(prepared);
      tables.push(documentVersionsTable);
    }
    const expected = (await fresh.prepare(catalogQuery).all<{ name: string; type: string }>()).results;
    const catalog = await original.prepare(catalogQuery).all<{ name: string; type: string }>();
    const extra = catalog.results.filter(row => !expected.some(item => item.name === row.name && item.type === row.type));
    if (extra.length) throw new Error(`Consolidation would omit schema objects: ${extra.map(row => row.name).join(", ")}`);
    for (const name of tables) {
      if (metadata.has(name)) continue;
      const populated = await original.prepare(`select 1 from "${name}" limit 1`).first();
      if (populated) throw new Error(`Consolidation would omit initial data in ${name}`);
    }
    sqlite = await fingerprint(fresh, tables);
    assertFingerprint(sqlite, await fingerprint(original, tables));
  } finally {
    original.close();
    fresh.close();
  }
  const artifact = sqliteSql.length ? [
    'import { SchemaCommand } from "@platform/database/schema.ts";',
    'import type { Database } from "@platform/capability/contracts.ts";',
    '',
    'export const consolidated = true;',
    '',
    `const portable = new SchemaCommand(${JSON.stringify(schema)});`,
    `const sqlite = ${JSON.stringify(sqliteSql, null, 2)};`,
    '',
    'export function migrate(database: Database) {',
    '  return [',
    '    ...portable.statements(database),',
    '    ...(database.dialect === "sqlite" ? sqlite.map(sql => database.prepare(sql)) : []),',
    '  ];',
    '}',
    '',
  ].join("\n") : [
    'import { SchemaCommand } from "@platform/database/schema.ts";',
    '',
    'export const consolidated = true;',
    '',
    'export default [new SchemaCommand(`',
    schema.replace(/[\\`$]/g, "\\$&"),
    '`)];',
    '',
  ].join("\n");
  const baseline = { version: "0000", name: "baseline", checksum: digest(sqliteSql.length ? artifact : steps.join(";\n\n") + ";\n") };
  const manifest: Manifest = { format: 2, from: source, baseline, schemas: { sqlite }, ...(sqliteSql.length ? { sqliteDocumentVersions: true } : {}) };
  await mkdir(directory);
  await writeFile(join(directory, "0000_baseline.ts"), artifact, { flag: "wx" });
  await writeFile(join(directory, manifestName), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  return { directory, merged: source.map(item => item.version), baseline: baseline.checksum };
}

export async function rebaseline(database: Database, root: string, file: string, apply: boolean) {
  const { manifest, members } = await readManifest(root, file);
  const run = async () => {
    const dialect = readDialect(database);
    const expected = manifest.schemas[dialect];
    if (!expected) throw new Error(`The manifest has no verified ${dialect} reference schema`);
    const current = await readVersions(database);
    const adopted = sameHistory(current, [manifest.baseline]);
    if (!adopted && !sameHistory(current, manifest.from)) {
      throw new Error("The database migration history does not match the completed source chain");
    }
    if (dialect !== "sqlite") await requireBaselineMembers(database, dialect, members);
    assertFingerprint(expected, await fingerprint(database, baselineTables(manifest, dialect), manifest.format));
    if (dialect === "sqlite") {
      const foreignKeys = await database.prepare("pragma foreign_key_check").all();
      if (foreignKeys.results.length) throw new Error("Foreign key validation failed");
    }
    if (apply && !adopted) {
      await database.prepare(migrationHistorySql).run();
      const key = digest(JSON.stringify([manifest.from, manifest.baseline]));
      await database.batch([
        database.prepare(`insert into ${archive} (adoption,version,name,checksum,execution_ms,applied_at)
          select ?, version,name,checksum,execution_ms,applied_at from database_migration_records`).bind(key),
        database.prepare("delete from database_migration_records"),
        database.prepare("insert into database_migration_records (version,name,checksum,execution_ms,applied_at) values (?,?,?,?,?)")
          .bind(manifest.baseline.version, manifest.baseline.name, manifest.baseline.checksum, 0, new Date().toISOString()),
      ]);
    }
    return { currentVersion: apply || adopted ? "0000" : current.at(-1)?.version, adopted: apply || adopted, verifiedTables: Object.keys(expected).length };
  };
  return apply ? withDatabaseCommandLock(database, run) : run();
}

export async function recordBaselineReference(database: Database, root: string, file: string) {
  const { manifest, members } = await readManifest(root, file);
  const dialect = readDialect(database);
  if (dialect === "sqlite") throw new Error("The SQLite reference is generated from the consolidated schema");
  if (!sameHistory(await readVersions(database), [manifest.baseline])) {
    throw new Error("Reference database must be initialized with only the new baseline");
  }
  const adopted = await database.prepare("select 1 from sqlite_master where type = 'table' and name = ?").bind(archive).first();
  if (adopted) throw new Error("A database adopted from an older baseline cannot be used as a reference");
  await requireBaselineMembers(database, dialect, members);
  const reference = await fingerprint(database, baselineTables(manifest, dialect), manifest.format);
  const lock = file + ".lock";
  await lockManifest(lock);
  try {
    const { manifest: current } = await readManifest(root, file);
    if (current.format !== manifest.format) throw new Error("Baseline manifest format changed during reference capture");
    const existing = current.schemas[dialect];
    if (existing) {
      assertFingerprint(existing, reference);
    } else {
      const temporary = join(lock, manifestName);
      await writeFile(temporary, JSON.stringify({ ...current, schemas: { ...current.schemas, [dialect]: reference } }, null, 2) + "\n");
      await rename(temporary, file);
    }
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
  return { dialect, verifiedTables: Object.keys(reference).length };
}

async function lockManifest(directory: string) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      await mkdir(directory);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        throw new Error(`Baseline manifest is being updated. If the writer has exited, clear ${directory} and retry.`);
      }
      await setTimeout(50);
    }
  }
}

async function readManifest(root: string, file: string) {
  const manifest = JSON.parse(await readFile(file, "utf8")) as Manifest;
  const [baseline] = await loadMigrations(root);
  if ((manifest.format !== 1 && manifest.format !== 2) || !Array.isArray(manifest.from) || manifest.from.length < 2 ||
    !baseline?.consolidated || !manifest.baseline || !sameHistory([baseline], [manifest.baseline]) ||
    !manifest.schemas?.sqlite || Object.keys(manifest.schemas.sqlite).length === 0) {
    throw new Error("Install the consolidated baseline matching the manifest before using this command");
  }
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    await applyMigration(database, baseline);
    const tables = (await database.prepare(
      "select name from sqlite_master where type='table' and name not like 'sqlite_%'",
    ).all<{ name: string }>()).results.map(row => row.name);
    assertFingerprint(await fingerprint(database, tables), manifest.schemas.sqlite);
    if (Boolean(manifest.sqliteDocumentVersions) !== tables.includes(documentVersionsTable)) {
      throw new Error("Baseline manifest does not match the SQLite document-version schema");
    }
    const members = await baselineMembers(database);
    const portable = (member: SchemaMember) => !manifest.sqliteDocumentVersions || member.table_name !== documentVersionsTable;
    return { manifest, members: { columns: members.columns.filter(portable), indexes: members.indexes.filter(portable) } };
  } finally {
    database.close();
  }
}

function baselineTables(manifest: Manifest, dialect: Dialect) {
  const tables = Object.keys(manifest.schemas.sqlite!);
  return dialect === "sqlite" || !manifest.sqliteDocumentVersions ? tables : tables.filter(table => table !== documentVersionsTable);
}

async function baselineMembers(database: Database): Promise<BaselineMembers> {
  const [columns, indexes] = await Promise.all([
    database.prepare(
      "select t.name as table_name,c.name as name from sqlite_master t, pragma_table_info(t.name) c where t.type='table' and t.name not like 'sqlite_%'",
    ).all<SchemaMember>(),
    database.prepare(
      "select tbl_name as table_name,name from sqlite_master where type='index' and sql is not null",
    ).all<SchemaMember>(),
  ]);
  return { columns: columns.results, indexes: indexes.results };
}

async function requireBaselineMembers(database: Database, dialect: "mysql" | "postgres", expected: BaselineMembers) {
  const scope = dialect === "mysql" ? "database()" : "current_schema()";
  const columns = `select c.table_name as table_name,c.column_name as name
    from information_schema.columns c
    join information_schema.tables t on t.table_schema=c.table_schema and t.table_name=c.table_name
    where c.table_schema=${scope} and t.table_type='BASE TABLE'`;
  const indexes = dialect === "mysql"
    ? "select distinct table_name as table_name,index_name as name from information_schema.statistics where table_schema=database()"
    : "select tablename as table_name,indexname as name from pg_indexes where schemaname=current_schema()";
  const [actualColumns, actualIndexes] = await Promise.all([
    database.prepare(columns).all<SchemaMember>(),
    database.prepare(indexes).all<SchemaMember>(),
  ]);
  assertMembersPresent(expected.columns, actualColumns.results, "column");
  assertMembersPresent(expected.indexes, actualIndexes.results, "index");
}

function assertMembersPresent(expected: readonly SchemaMember[], actual: readonly SchemaMember[], kind: "column" | "index") {
  const identity = (member: SchemaMember) => `${member.table_name}.${member.name}`;
  const present = new Set(actual.map(identity));
  for (const member of expected) {
    const name = identity(member);
    if (!present.has(name)) throw new Error(`Baseline schema is missing ${kind}: ${name}`);
  }
}

async function readVersions(database: Database) {
  return (await database.prepare(
    "select version,name,checksum from database_migration_records order by version",
  ).all<Version>()).results;
}

function sameHistory(current: readonly Version[], expected: readonly Version[]) {
  return current.length === expected.length && current.every((row, index) =>
    row.version === expected[index]?.version && row.name === expected[index]?.name && row.checksum === expected[index]?.checksum);
}

function readDialect(database: Database): Dialect {
  if (!database.dialect) throw new Error("Database dialect is unavailable. Use a local or direct database endpoint");
  return database.dialect;
}

async function fingerprint(database: Database, tables: readonly string[], format: Manifest["format"] = 2): Promise<Fingerprint> {
  const entries: [string, string][] = [];
  for (const table of tables) {
    if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new Error(`Invalid baseline table: ${table}`);
    entries.push([table, digest(JSON.stringify(await tableDefinition(database, table, format)))]);
  }
  return Object.fromEntries(entries);
}

async function tableDefinition(database: Database, table: string, format: Manifest["format"]) {
  if (database.dialect === "sqlite") {
    const definitions = await sqliteTableDefinitions(database, table);
    if (!definitions.some(row => row.type === "table")) throw new Error(`Missing baseline table: ${table}`);
    return definitions.map(row => [row.type, row.name, sqliteDefinition(row.sql, row.type === "table")]);
  }
  if (database.dialect === "mysql") {
    const row = await database.prepare(`show create table "${table}"`).first<{ "Create Table": string }>();
    if (!row?.["Create Table"]) throw new Error(`Missing baseline table: ${table}`);
    const lines = row["Create Table"].replace(/\sAUTO_INCREMENT=\d+/g, "").split("\n");
    return [lines.shift(), lines.pop(), lines.map(line => line.trim().replace(/,$/, "")).sort()];
  }
  const [columns, constraints, indexes] = await Promise.all([
    database.prepare(
      "select column_name,data_type,udt_name,character_maximum_length,is_nullable,column_default,collation_name,is_generated,generation_expression from information_schema.columns where table_schema=current_schema() and table_name=? order by column_name",
    ).bind(table).all(),
    database.prepare(
      "select c.conname,pg_get_constraintdef(c.oid) as definition from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname=current_schema() and t.relname=? order by c.conname",
    ).bind(table).all(),
    database.prepare(
      "select indexname,indexdef,format('%I.%I', schemaname, tablename) as relation from pg_indexes where schemaname=current_schema() and tablename=? order by indexname",
    ).bind(table).all<{ indexname: string; indexdef: string; relation: string }>(),
  ]);
  if (!columns.results.length) throw new Error(`Missing baseline table: ${table}`);
  const indexDefinitions = indexes.results.map(({ indexname, indexdef, relation }) => ({
    indexname,
    indexdef: format === 1 ? indexdef : localPostgresIndex(indexdef, relation, table),
  }));
  return [columns.results, constraints.results, indexDefinitions];
}

function localPostgresIndex(definition: string, relation: string, table: string) {
  const header = /^CREATE (?:UNIQUE )?INDEX (?:"(?:[^"]|"")*"|[^ ]+) ON (?:ONLY )?/.exec(definition)?.[0];
  if (!header || !definition.startsWith(relation + " USING ", header.length)) {
    throw new Error(`Unexpected PostgreSQL index definition for ${table}`);
  }
  return header + table + definition.slice(header.length + relation.length);
}

function sqliteDefinition(sql: string, table: boolean) {
  const tokens = (sql.match(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\/\*[\s\S]*?\*\/|\w+|[^\s]/g) ?? [])
    .filter(token => !token.startsWith("/*"))
    .map(token => token.startsWith("'") ? token : token.replace(/^"|"$/g, "").toLowerCase());
  if (!table) return tokens;
  const start = tokens.indexOf("(");
  const parts: string[] = [];
  let depth = 0;
  let part: string[] = [];
  const end = tokens.lastIndexOf(")");
  for (const token of tokens.slice(start + 1, end)) {
    if (token === "," && depth === 0) {
      parts.push(JSON.stringify(part));
      part = [];
      continue;
    }
    if (token === "(") depth++;
    if (token === ")") depth--;
    part.push(token);
  }
  parts.push(JSON.stringify(part));
  return [tokens.slice(0, start), parts.sort(), tokens.slice(end + 1)];
}

function assertFingerprint(expected: Fingerprint, actual: Fingerprint) {
  const differing = Object.keys({ ...expected, ...actual }).filter(table => expected[table] !== actual[table]);
  if (differing.length) throw new Error(`Baseline schema differs in: ${differing.join(", ")}`);
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
