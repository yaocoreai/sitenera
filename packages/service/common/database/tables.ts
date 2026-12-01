import { schema } from "@platform/database/schema.ts";

export const migrationTables = [
  schema.define("database_migration_records", (t) => [
    t.string("version", 4).primary(),
    t.text("name"),
    t.text("checksum"),
    t.integer("execution_ms"),
    t.string("applied_at", 64),
    t.index(["applied_at", "version"], "database_migration_records_applied_idx"),
  ]),
  schema.define("database_migration_lock", (t) => [
    t.string("lock_key", 16).primary(),
    t.text("owner_id"),
    t.text("expires_at"),
    t.text("updated_at"),
    t.check("database_migration_lock_key_check", "lock_key = 'schema'"),
  ]),
] as const;

export const seedTables = [
  schema.define("database_seed_records", (t) => [
    t.string("seed_key", 160).primary(),
    t.text("checksum"),
    t.text("applied_at"),
    t.check(
      "database_seed_records_key_check",
      "length(seed_key) between 1 and 160 and lower(seed_key) = seed_key",
    ),
    t.check("database_seed_records_checksum_check", "length(checksum) between 8 and 128"),
  ]),
] as const;
