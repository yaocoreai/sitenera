import { schema } from "@platform/database/schema.ts";
import { migrationTables, seedTables } from "@service/common/database/tables.ts";
import { challengeTables } from "@service/common/challenge/tables.ts";
import { configTables } from "@service/common/config/tables.ts";
import { enumTables } from "@service/common/enum/tables.ts";
import { eventTables } from "@service/common/event/tables.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import { scheduleTables } from "@service/common/schedule/tables.ts";
import { aiTables } from "@service/common/ai/tables.ts";
import { emailTables } from "@service/common/email/tables.ts";
import { paymentTables } from "@service/common/payment/tables.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { translationTables } from "@service/common/translation/tables.ts";
import { adminTables } from "@service/features/admin/tables.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { commentTables } from "@service/features/comment/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { surveyTables } from "@service/features/survey/tables.ts";
import { guestTables } from "@service/features/guest/tables.ts";
import { memberTables } from "@service/features/member/tables.ts";

export const applicationDatabaseSchema = schema.catalog(
  migrationTables,
  seedTables,
  configTables,
  enumTables,
  queueTables,
  eventTables,
  scheduleTables,
  translationTables,
  challengeTables,
  guestTables,
  adminTables,
  memberTables,
  cmsTables,
  surveyTables,
  analyticsTables,
  chatTables,
  commentTables,
  storageTables,
  aiTables,
  emailTables,
  paymentTables,
);

const tablesAfterBaseline = new Set([
  "translation_source_intents", "chat_preview_sessions", "translation_releases",
  "translation_release_records", "translation_publication_locales",
]);

export const baselineDatabaseSchema = applicationDatabaseSchema.filter(table => !tablesAfterBaseline.has(table.name)).map(table =>
  table.name === "cms_page_locales" ? { ...table, columns: table.columns.filter(column => column.name !== "published") }
    : table.name === "chat_submissions" ? { ...table, columns: table.columns.filter(column => column.name !== "page_path" && column.name !== "locale") }
    : table.columns.some(column => column.mysqlBinary) ? { ...table, columns: table.columns.map(({ mysqlBinary: _mysqlBinary, ...column }) => column) }
    : table,
);
