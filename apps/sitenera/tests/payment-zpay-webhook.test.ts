import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { signZPayParameters } from "@service/common/payment/drivers/zpay-signature.ts";
import { processZPayWebhook, receiveZPayWebhook } from "@service/common/payment/drivers/zpay-webhook.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("persists and deduplicates verified ZPAY notifications and confirms the order before recording a charge", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zpay-webhook-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    const merchant = "20220715225121123456789";
    await config.set("payment.driver.zpay", { visibility: "private", value: { enabled: true, mode: "live", accountId: merchant, apiKey: "secret", channel: "alipay", webhookOrigin: "https://shop.example" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let goodRemote = false;
    const remoteFetch: typeof fetch = async () => new Response(`{"code":1,"pid":${merchant},"out_trade_no":"123456","trade_no":"trade1","type":"alipay","status":1,"money":"${goodRemote ? "10.00" : "11.00"}"}`);
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: (id: string) => processZPayWebhook({ database: db, config, queue: runtime.queue }, id, { fetch: remoteFetch }) }; throw new Error(`Unexpected capability ${name}`); },
    } });
    const deps = { database: db, config, queue: runtime.queue };
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("123456", "zpay", merchant, "live", "member", "member", "order", "order", "{}", 1000, "CNY", "open", 1, at, at).run();
    const params = { pid: merchant, type: "alipay", out_trade_no: "123456", trade_no: "trade1", trade_status: "TRADE_SUCCESS", money: "10.00", name: "Product" };
    const body = (values: Record<string, string>, secret = "secret") => new TextEncoder().encode(new URLSearchParams({ ...values, sign: signZPayParameters(values, secret), sign_type: "MD5" }).toString());
    await assert.rejects(() => receiveZPayWebhook(deps, body(params, "wrong")), /signature/i);
    await assert.rejects(() => receiveZPayWebhook(deps, body({ ...params, money: "9.00" })), /Invalid ZPAY notification/);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook").first<{ count: number }>())?.count, 0);
    const first = await receiveZPayWebhook(deps, body(params));
    assert.equal(first.duplicate, false);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(first.id).first<{ status: string }>())?.status, "retry");
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    goodRemote = true;
    await processZPayWebhook(deps, first.id, { fetch: remoteFetch });
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(first.id).first<{ status: string }>())?.status, "processed");
    assert.deepEqual(await db.prepare("select provider_charge_id,status,amount,currency from payment_charge").first(), { provider_charge_id: "trade1", status: "succeeded", amount: 1000, currency: "CNY" });
    assert.equal((await db.prepare("select status from payment_checkout where id='123456'").first<{ status: string }>())?.status, "completed");
    assert.equal((await receiveZPayWebhook(deps, body(params))).duplicate, true);
    assert.equal((await db.prepare("select count(*) as count from payment_transition").first<{ count: number }>())?.count, 1);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});
