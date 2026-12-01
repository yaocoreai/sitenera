import type { Database } from "@platform/capability/contracts.ts";

export const surveyEmailReceiptIdMysqlSql =
  "alter table survey_deliveries modify column email_receipt_id varchar(255) character set ascii null";

export async function migrate(database: Database) {
  return database.dialect === "mysql" ? [database.prepare(surveyEmailReceiptIdMysqlSql)] : [];
}
