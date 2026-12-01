import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { exerciseWaffoWebhook } from "./integration/sql-site-waffo-webhook.ts";

it("persists a verified Waffo event and queue job without buyer data, then deduplicates delivery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "waffo-webhook-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await exerciseWaffoWebhook(db, config, "guest");
  } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
});
