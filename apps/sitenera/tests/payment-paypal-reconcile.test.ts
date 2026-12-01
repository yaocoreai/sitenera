import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { reconcilePayPalOrder } from "@service/common/payment/drivers/paypal-reconcile.ts";
import { processPayPalWebhook, receivePayPalWebhook, reconcilePayPalPayments } from "@service/common/payment/drivers/paypal-notifications.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("persists a capture intent, retries the same request after a timeout, and records only a verified capture", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paypal-reconcile-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); } } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout1", "paypal", "client", "test", "member", "member", "order", "order", "{}", 125, "USD", "open", 1, "ORDER1", at, at).run();
    const settings = { accountId: "client", apiKey: "secret", mode: "test" as const, options: { merchantId: "MERCHANT1" } };
    let captureCount = 0;
    let merchant = "MERCHANT1";
    let completed = false;
    const keys: string[] = [];
    const unit = () => ({ reference_id: "checkout1", custom_id: "checkout1", payee: { merchant_id: merchant }, amount: { currency_code: "USD", value: "1.25" }, ...(completed ? { payments: { captures: [{ id: "CAPTURE1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } }] } } : {}) });
    const fetchMock: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
      if (path === "/v2/checkout/orders/ORDER1") return Response.json({ id: "ORDER1", status: completed ? "COMPLETED" : "APPROVED", purchase_units: [unit()] });
      if (path === "/v2/checkout/orders/ORDER1/capture") {
        keys.push(new Headers(init?.headers).get("paypal-request-id")!);
        if (++captureCount === 1) throw new Error("timeout");
        completed = true;
        return Response.json({ id: "ORDER1", status: "COMPLETED", purchase_units: [unit()] });
      }
      throw new Error("unexpected PayPal request");
    };
    const deps = { database: db, queue: runtime.queue };
    const input = { settings, orderId: "ORDER1", fetch: fetchMock };
    merchant = "OTHER";
    await assert.rejects(() => reconcilePayPalOrder(deps, input), /identity/);
    assert.equal(captureCount, 0);
    merchant = "MERCHANT1";
    await assert.rejects(() => reconcilePayPalOrder(deps, input), /timeout/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    assert.equal((await db.prepare("select status from payment_operation where kind='capture'").first<{ status: string }>())?.status, "pending");
    await assert.rejects(() => reconcilePayPalOrder(deps, { ...input, now: Date.now() + 6 * 60 * 60 * 1000 }), /requires reconciliation/);
    assert.equal(captureCount, 1);
    await reconcilePayPalOrder(deps, input);
    assert.equal(keys[0], keys[1]);
    assert.deepEqual(await db.prepare("select provider_charge_id,status,amount,currency from payment_charge").first(), { provider_charge_id: "CAPTURE1", status: "succeeded", amount: 125, currency: "USD" });
    assert.equal((await db.prepare("select status from payment_checkout where id='checkout1'").first<{ status: string }>())?.status, "completed");
    await reconcilePayPalOrder(deps, input);
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 1);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("verifies and persists PayPal notifications before processing and deduplicates repeated deliveries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paypal-webhook-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.driver.paypal", { visibility: "private", value: { enabled: true, mode: "test", accountId: "client", merchantId: "MERCHANT1", apiKey: "secret", webhookId: "WH-123" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let valid = false;
    let completed = false;
    const fetchMock: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
      if (path === "/v1/notifications/verify-webhook-signature") return Response.json({ verification_status: valid ? "SUCCESS" : "FAILURE" });
      if (path === "/v2/payments/refunds/REFUND1") return Response.json({ id: "REFUND1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } });
      const unit = { reference_id: "checkout1", custom_id: "checkout1", payee: { merchant_id: "MERCHANT1" }, amount: { currency_code: "USD", value: "1.25" }, ...(completed ? { payments: { captures: [{ id: "CAPTURE1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } }] } } : {}) };
      if (path === "/v2/checkout/orders/ORDER1") return Response.json({ id: "ORDER1", status: completed ? "COMPLETED" : "APPROVED", purchase_units: [unit] });
      if (path === "/v2/checkout/orders/ORDER1/capture") { completed = true; return Response.json({ id: "ORDER1", status: "COMPLETED", purchase_units: [{ ...unit, payments: { captures: [{ id: "CAPTURE1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } }] } }] }); }
      throw new Error("unexpected PayPal request");
    };
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: (id: string) => processPayPalWebhook({ database: db, config, queue: runtime.queue }, id, { fetch: fetchMock }) }; throw new Error(`Unexpected capability ${name}`); },
    } });
    const deps = { database: db, config, queue: runtime.queue };
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout1", "paypal", "client", "test", "member", "member", "order", "order", "{}", 125, "USD", "open", 1, "ORDER1", at, at).run();
    const headers = new Headers({ "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "transmission", "paypal-transmission-sig": "signature", "paypal-transmission-time": "2026-01-01T00:00:00Z" });
    const body = new TextEncoder().encode(JSON.stringify({ id: "EVENT1", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: "ORDER1" } }));
    const input = { body, headers, fetch: fetchMock };
    await assert.rejects(() => receivePayPalWebhook(deps, input), /signature/);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook").first<{ count: number }>())?.count, 0);
    valid = true;
    const first = await receivePayPalWebhook(deps, input);
    assert.equal(first.duplicate, false);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(first.id).first<{ status: string }>())?.status, "processed");
    assert.equal((await db.prepare("select status from payment_checkout where id='checkout1'").first<{ status: string }>())?.status, "completed");
    assert.equal((await receivePayPalWebhook(deps, input)).duplicate, true);
    assert.equal((await db.prepare("select count(*) as count from payment_transition").first<{ count: number }>())?.count, 1);
    const charge = await db.prepare("select id from payment_charge where provider_charge_id='CAPTURE1'").first<{ id: string }>();
    await db.prepare("update payment_charge set refund_reserved=125 where id=?").bind(charge!.id).run();
    const old = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,provider_refund_id,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund1", "paypal", "client", "test", charge!.id, "REFUND1", 125, "USD", "pending", 1, old, old).run();
    await reconcilePayPalPayments(deps, Date.now(), { fetch: fetchMock });
    assert.equal((await db.prepare("select status from payment_refund where id='refund1'").first<{ status: string }>())?.status, "succeeded");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 125, refund_reserved: 0 });
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});
