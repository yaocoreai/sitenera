import { exerciseConcurrentRefund, exerciseLargeRefund } from "./integration/sql-site-refund.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { paymentTables } from "@service/common/payment/tables.ts";
import { translateSqliteSubsetSqlForMysql } from "@platform/database/mysql-subset-sql.ts";
import { translateSqliteSubsetSqlForPostgres } from "@platform/database/postgres-subset-sql.ts";
import { exerciseRefundReconciliation } from "./integration/sql-site-refund-reconciliation.ts";

it("keeps an accepted asynchronous refund without a provider ID pending and never resends it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-refund-pending-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await exerciseConcurrentRefund(db, config, "guest");
  } finally { db.close(); await rm(dir, { recursive: true, force: true }); }
});

it("preserves safe integer amounts above 32-bit range through partial and final refunds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-large-refund-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  try {
    const sql = renderSqlSchema(paymentTables);
    for (const name of ["payment_checkout", "payment_charge", "payment_refund"]) {
      const table = sql.split(";\n").find((statement) => statement.includes(`CREATE TABLE ${name} (`));
      assert.ok(table);
      assert.match(translateSqliteSubsetSqlForMysql(table), /amount BIGINT NOT NULL/i);
      assert.match(translateSqliteSubsetSqlForPostgres(table), /amount BIGINT NOT NULL/i);
    }
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await exerciseLargeRefund(db, config, "guest");
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("reserves refund amounts atomically and recovers unknown provider outcomes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-refund-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await exerciseRefundReconciliation(db, config, "guest");
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
