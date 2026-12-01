import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { splitSql } from "@platform/database/split-sql.ts";
import { translationPublicationLocaleTable } from "@service/common/translation/release-tables.ts";

export async function migrate(database: Database) {
  return splitSql(renderSqlSchema([translationPublicationLocaleTable])).map(sql => database.prepare(sql));
}
