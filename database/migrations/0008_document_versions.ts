import type { Database } from "@platform/capability/contracts.ts";

export async function migrate(database: Database) {
  if (database.dialect !== "sqlite") return [];
  const statements = [database.prepare("CREATE TABLE document_versions (scope TEXT PRIMARY KEY, revision INTEGER NOT NULL)")];
  for (const [table, scope, filter, columns] of [
    ["config_records", "'site-seo'", "ROW.key='cms.site.seo'", ["value_raw", "deleted_at"]],
    ["translation_records", "'translation:' || lower(ROW.locale)", "ROW.key LIKE 'cms.%'", ["value_json", "source_version", "source_checksum"]],
    ["translation_sources", "'ja-source'", "ROW.key LIKE 'cms.%'", ["version", "checksum"]],
    ["translation_source_intents", "'ja-source'", "ROW.key LIKE 'cms.%'", ["state", "source_checksum"]],
    ["cms_seo_pages", "'page:' || ROW.page_id", "1", ["content_json", "noindex"]],
    ["cms_seo_locales", "'page:' || ROW.page_id", "1", ["title", "description", "keywords", "image_json", "noindex"]],
    ["cms_seo_modules", "'module:' || ROW.module_id", "1", ["content_json"]],
    ["cms_page_locales", "'page:' || ROW.page_id", "1", ["published", "content_json"]],
    ["config_records", "'consent'", "ROW.key='cms.site.consent'", ["value_raw", "deleted_at"]],
  ] as const) {
    for (const event of ["INSERT", "UPDATE", "DELETE"]) {
      const row = event === "DELETE" ? "OLD" : "NEW";
      const changed = event === "UPDATE" ? " AND (" + columns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(" OR ") + ")" : "";
      const name = table + "_" + statements.length;
      statements.push(database.prepare(`CREATE TRIGGER document_version_${name} AFTER ${event} ON ${table}
        WHEN ${filter.replaceAll("ROW.", row + ".")}${changed} BEGIN
        INSERT INTO document_versions(scope,revision) VALUES (${scope.replaceAll("ROW.", row + ".")},1)
        ON CONFLICT(scope) DO UPDATE SET revision=revision+1; END`));
    }
  }
  return statements;
}
