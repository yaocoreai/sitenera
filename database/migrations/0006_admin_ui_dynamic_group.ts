import type { Database } from "@platform/capability/contracts.ts";

export function migrate(database: Database) {
  return [
    "translation_groups",
    "translation_group_locales",
    "translation_sources",
    "translation_work",
    "translation_source_intents",
  ].map((table) => database.prepare(`update ${table} set group_key = ? where group_key = ?`)
    .bind("admin-ui-dynamic", "admin.ui"));
}
