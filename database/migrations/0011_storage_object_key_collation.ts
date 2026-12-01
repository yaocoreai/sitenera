import type { Database } from "@platform/capability/contracts.ts";

const tables = [
  { name: "storage_objects", nullable: false, live: "deleted_at is null" },
  { name: "storage_entries", nullable: true, live: "deleted_at is null and object_key is not null" },
  { name: "storage_upload_sessions", nullable: false, live: "status in ('pending', 'cleanup_pending')" },
] as const;

const collation = "utf8mb4_0900_bin";
const objectKeyType = `varchar(760) character set utf8mb4 collate ${collation}`;

export async function migrate(database: Database) {
  if (database.dialect !== "mysql") return [];
  const { results: columns } = await database.prepare(
    "select table_name as table_name,column_name as name,column_type as type,is_nullable as nullable,collation_name as collation,extra as extra from information_schema.columns where table_schema=database() and table_name in (?,?,?) and column_name in ('object_key','u0_object_key')",
  ).bind(...tables.map(table => table.name)).all<{
    table_name: string;
    name: string;
    type: string;
    nullable: string;
    collation: string | null;
    extra: string;
  }>();

  return tables.flatMap(table => {
    const key = columns.find(column => column.table_name === table.name && column.name === "object_key");
    const uniqueKey = columns.find(column => column.table_name === table.name && column.name === "u0_object_key");
    if (key?.type !== "varchar(760)" || key.nullable !== (table.nullable ? "YES" : "NO") || key.extra !== "" ||
        uniqueKey?.type !== "varchar(760)" || uniqueKey.nullable !== "YES" || uniqueKey.extra !== "STORED GENERATED") {
      throw new Error(`Unexpected MySQL object key definition in ${table.name}`);
    }
    if (key.collation === collation && uniqueKey.collation === collation) return [];

    return [database.prepare(
      `alter table ${table.name}
       modify column object_key ${objectKeyType} ${table.nullable ? "null" : "not null"},
       modify column u0_object_key ${objectKeyType} generated always as
         (case when ${table.live} then object_key else null end) stored`,
    )];
  });
}
