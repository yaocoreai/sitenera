import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Database } from "@platform/capability/contracts.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { applicationDatabaseSchema } from "../../../../database/schema.ts";
import type { Config } from "@service/common/config/contracts.ts";
import { createConfigService } from "@service/common/config/service.ts";

export async function withPaymentFixture(run: (db: Database, config: Config, subjectId: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "payment-workflow-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    await run(db, createConfigService({ database: db, cache: await openCache({ CACHE_DIR: directory }) }), "guest");
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
}
