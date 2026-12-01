import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
import { reconcileCreemCheckout } from "@service/common/payment/drivers/creem-reconcile.ts";
import { processCreemWebhook, receiveCreemWebhook, reconcileCreemPayments } from "@service/common/payment/drivers/creem-notifications.ts";
import { reconcileCreemSubscription } from "@service/common/payment/drivers/creem-subscription.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("verifies the Creem checkout, product and paid transaction before completing a local payment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creem-reconcile-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); } } });
    const now = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("local", "creem", "sto_123", "test", "member", "member", "order", "order", '{"kind":"one_time"}', 1200, "USD", "unknown", 1, now, now).run();
    let amountPaid = 1100;
    const fetchMock: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/checkouts") return Response.json({ id: "ch_123", mode: "test", status: "completed", request_id: "local", product: "prod_123", order: { id: "ord_123", transaction: "tran_123" } });
      if (path === "/v1/products/prod_123") return Response.json({ id: "prod_123", mode: "test", price: 1200, currency: "USD", billing_type: "onetime", tax_mode: "inclusive" });
      if (path === "/v1/transactions") return Response.json({ id: "tran_123", mode: "test", status: "paid", order: "ord_123", amount_paid: amountPaid, currency: "USD" });
      throw new Error("Unexpected request");
    };
    const deps = { database: db, queue: runtime.queue };
    const input = { settings: { accountId: "sto_123", mode: "test" as const, apiKey: "secret", options: { webhookId: "wh_123", taxCategory: "saas" } }, checkoutId: "ch_123", localId: "local", fetch: fetchMock };
    await assert.rejects(() => reconcileCreemCheckout(deps, input), /transaction does not match/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    amountPaid = 1200;
    await reconcileCreemCheckout(deps, input);
    await reconcileCreemCheckout(deps, input);
    assert.equal((await db.prepare("select status from payment_checkout where id='local'").first<{ status: string }>())?.status, "completed");
    assert.deepEqual(await db.prepare("select provider_charge_id,status,amount,currency from payment_charge").first(), { provider_charge_id: "tran_123", status: "succeeded", amount: 1200, currency: "USD" });
    assert.equal((await db.prepare("select count(*) as count from payment_transition").first<{ count: number }>())?.count, 1);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("links a free trial to its verified checkout and tracks activation and scheduled cancellation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creem-subscription-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); } } });
    const now = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("local", "creem", "sto_123", "test", "member", "member", "order", "order", '{"kind":"recurring","interval":"month","trialDays":7}', 1200, "USD", "open", 1, "ch_123", now, now).run();
    let state = "trialing";
    let subscription = "sub_123";
    const reader = {
      async getSubscription() { return { id: "sub_123", mode: "test", status: state, product: "prod_123", metadata: { checkout_id: "local" }, current_period_end_date: "2026-12-01T00:00:00Z" }; },
      async getCheckout() { return { id: "ch_123", mode: "test", status: "completed", request_id: "local", product: "prod_123", subscription }; },
      async getProduct() { return { id: "prod_123", mode: "test", price: 1200, currency: "USD", billing_type: "recurring", billing_period: "every-month", trial_period_days: 7, trial_price: null, tax_mode: "inclusive" }; },
    };
    const deps = { database: db, queue: runtime.queue };
    const input = { account: "sto_123", mode: "test" as const, providerSubscriptionId: "sub_123", reader, localCheckoutId: "local" };
    let trialAmount = 0;
    const trialFetch: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/checkouts") return Response.json({ ...await reader.getCheckout(), order: { id: "ord_123", transaction: "tran_trial" } });
      if (path === "/v1/products/prod_123") return Response.json(await reader.getProduct());
      if (path === "/v1/transactions") return Response.json({ id: "tran_trial", mode: "test", status: "paid", order: "ord_123", amount_paid: trialAmount, currency: "USD" });
      throw new Error("Unexpected request");
    };
    const trialCheckout = { settings: { accountId: "sto_123", mode: "test" as const, apiKey: "secret", options: { webhookId: "wh_123", taxCategory: "saas" } }, checkoutId: "ch_123", localId: "local", fetch: trialFetch };
    assert.equal((await reconcileCreemCheckout(deps, trialCheckout)).trial, true);
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    trialAmount = 1200;
    await assert.rejects(() => reconcileCreemCheckout(deps, trialCheckout), /trial transaction is not free/);
    subscription = "sub_other";
    await assert.rejects(() => reconcileCreemSubscription(deps, input), /checkout mismatch/);
    subscription = "sub_123";
    const trial = await reconcileCreemSubscription(deps, input);
    assert.equal(trial.status, "trialing");
    assert.equal(trial.trialEnd, "2026-12-01T00:00:00.000Z");
    assert.equal((await db.prepare("select status from payment_checkout where id='local'").first<{ status: string }>())?.status, "completed");
    state = "scheduled_cancel";
    const canceledTrial = await reconcileCreemSubscription(deps, input);
    assert.equal(canceledTrial.status, "trialing");
    assert.equal(canceledTrial.cancelAtPeriodEnd, true);
    state = "active";
    assert.equal((await reconcileCreemSubscription(deps, input)).status, "active");
    state = "scheduled_cancel";
    assert.equal((await reconcileCreemSubscription(deps, input)).cancelAtPeriodEnd, true);
    assert.equal((await db.prepare("select count(*) as count from payment_subscription").first<{ count: number }>())?.count, 1);
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.driver.creem", { visibility: "private", value: { enabled: true, mode: "test", accountId: "sto_123", apiKey: "secret", webhookId: "wh_123", webhookSecret: "signing-secret", taxCategory: "saas" } });
    let includeInvalid = true, paginate = false;
    const fetchMock: typeof fetch = async (url) => {
      const parsedUrl = new URL(String(url)), path = parsedUrl.pathname;
      if (path === "/v1/webhooks/wh_123") return Response.json({ id: "wh_123", mode: "test", store_id: "sto_123" });
      if (path === "/v1/subscriptions") return Response.json(await reader.getSubscription());
      if (path === "/v1/checkouts") return Response.json(await reader.getCheckout());
      if (path === "/v1/products/prod_123") return Response.json(await reader.getProduct());
      if (path === "/v1/transactions/search") {
        const page = Number(parsedUrl.searchParams.get("page_number"));
        return Response.json({ items: [...(includeInvalid && page === 1 ? [{ id: "tran_invalid", mode: "test", subscription: "sub_123", status: "paid", amount_paid: 1200, currency: "EUR" }] : []), ...(!paginate || page === 2 ? [{ id: "tran_missed", mode: "test", subscription: "sub_123", status: "paid", amount_paid: 1200, currency: "USD" }, { id: "tran_pending", mode: "test", subscription: "sub_123", status: "pending" }] : [])], pagination: { current_page: page, total_pages: paginate ? 2 : 1 } });
      }
      throw new Error("Unexpected request");
    };
    const reconcileAt = Date.now();
    await assert.rejects(() => reconcileCreemPayments({ ...deps, config }, reconcileAt, { fetch: fetchMock }), /Creem reconciliation failed/);
    assert.deepEqual(await db.prepare("select provider_charge_id,status,amount from payment_charge").first(), { provider_charge_id: "tran_missed", status: "succeeded", amount: 1200 });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription").first<{ reconcile_error: string }>())?.reconcile_error, "One or more Creem transactions require reconciliation");
    includeInvalid = false;
    await reconcileCreemPayments({ ...deps, config }, reconcileAt + 16 * 60_000, { fetch: fetchMock });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription").first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    includeInvalid = true;
    paginate = true;
    await assert.rejects(() => reconcileCreemPayments({ ...deps, config }, reconcileAt + 32 * 60_000, { fetch: fetchMock }), /Creem reconciliation failed/);
    assert.deepEqual(await db.prepare("select reconcile_cursor,reconcile_pass_error from payment_subscription").first(), { reconcile_cursor: "2", reconcile_pass_error: 1 });
    includeInvalid = false;
    await reconcileCreemPayments({ ...deps, config }, reconcileAt + 48 * 60_000, { fetch: fetchMock });
    assert.deepEqual(await db.prepare("select reconcile_cursor,reconcile_pass_error,reconcile_error from payment_subscription").first(), { reconcile_cursor: null, reconcile_pass_error: 0, reconcile_error: "One or more Creem transactions require reconciliation" });
    await reconcileCreemPayments({ ...deps, config }, reconcileAt + 64 * 60_000, { fetch: fetchMock });
    await reconcileCreemPayments({ ...deps, config }, reconcileAt + 80 * 60_000, { fetch: fetchMock });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription").first<{ reconcile_error: string | null }>())?.reconcile_error, null);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("persists signed Creem notifications, reconciles payment, and rejects conflicting deliveries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creem-webhook-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.driver.creem", { visibility: "private", value: { enabled: true, mode: "test", accountId: "sto_123", apiKey: "secret", webhookId: "wh_123", webhookSecret: "signing-secret", taxCategory: "saas" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const fetchMock: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/webhooks/wh_123") return Response.json({ id: "wh_123", mode: "test", store_id: "sto_123" });
      if (path === "/v1/checkouts") return Response.json({ id: "ch_123", mode: "test", status: "completed", request_id: "local", product: "prod_123", order: { id: "ord_123", transaction: "tran_123" } });
      if (path === "/v1/products/prod_123") return Response.json({ id: "prod_123", mode: "test", price: 1200, currency: "USD", billing_type: "onetime", tax_mode: "inclusive" });
      if (path === "/v1/transactions") return Response.json({ id: "tran_123", mode: "test", status: "paid", order: "ord_123", amount_paid: 1200, currency: "USD" });
      throw new Error("Unexpected request");
    };
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: (id: string) => processCreemWebhook({ database: db, config, queue: runtime.queue }, id, { fetch: fetchMock }) }; throw new Error(`Unexpected capability ${name}`); },
    } });
    const now = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("local", "creem", "sto_123", "test", "member", "member", "order", "order", '{"kind":"one_time"}', 1200, "USD", "unknown", 1, now, now).run();
    const body = new TextEncoder().encode(JSON.stringify({ id: "evt_123", eventType: "checkout.completed", object: { id: "ch_123", mode: "test", request_id: "local" } }));
    const sign = (data: Uint8Array) => createHmac("sha256", "signing-secret").update(data).digest("hex");
    const deps = { database: db, config, queue: runtime.queue };
    await assert.rejects(() => receiveCreemWebhook(deps, { body, headers: new Headers({ "creem-signature": "bad" }) }), /signature/);
    const headers = new Headers({ "creem-signature": sign(body) });
    const event = await receiveCreemWebhook(deps, { body, headers });
    assert.equal(event.duplicate, false);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(event.id).first<{ status: string }>())?.status, "processed");
    assert.equal((await db.prepare("select status from payment_checkout where id='local'").first<{ status: string }>())?.status, "completed");
    assert.equal((await receiveCreemWebhook(deps, { body, headers })).duplicate, true);
    const conflict = new TextEncoder().encode(JSON.stringify({ id: "evt_123", eventType: "checkout.completed", object: { id: "ch_other", mode: "test", request_id: "local" } }));
    await assert.rejects(() => receiveCreemWebhook(deps, { body: conflict, headers: new Headers({ "creem-signature": sign(conflict) }) }), /Conflicting/);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("does not attach a Creem refund notification to a newer refund when several local refunds match", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creem-refund-link-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.driver.creem", { visibility: "private", value: { enabled: true, mode: "test", accountId: "sto_123", apiKey: "secret", webhookId: "wh_123", webhookSecret: "signing-secret", taxCategory: "saas" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const fetchMock: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/webhooks/wh_123") return Response.json({ id: "wh_123", mode: "test", store_id: "sto_123" });
      if (path === "/v1/transactions") return Response.json({ id: "tran_123", mode: "test", status: "refunded", amount_paid: 1200, refunded_amount: 1200, currency: "USD" });
      throw new Error("Unexpected request");
    };
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: (id: string) => processCreemWebhook({ database: db, config, queue: runtime.queue }, id, { fetch: fetchMock }) }; throw new Error(`Unexpected capability ${name}`); },
    } });
    const earlier = "2026-01-01T00:00:00.000Z";
    const later = "2026-01-02T00:00:00.000Z";
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("local", "creem", "sto_123", "test", "member", "member", "order", "order", '{"kind":"one_time"}', 1200, "USD", "completed", 1, earlier, earlier).run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,refund_reserved,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge", "creem", "sto_123", "test", "local", "tran_123", 1200, "USD", 0, 1200, "succeeded", 1, earlier, earlier).run();
    await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund_old", "creem", "sto_123", "test", "charge", 1200, "USD", "failed", 2, earlier, earlier).run();
    await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund_new", "creem", "sto_123", "test", "charge", 1200, "USD", "pending", 1, later, later).run();
    const body = new TextEncoder().encode(JSON.stringify({ id: "evt_refund", eventType: "refund.created", object: { id: "ref_123", mode: "test", status: "succeeded", refund_amount: 1200, refund_currency: "USD", transaction: { id: "tran_123" } } }));
    const headers = new Headers({ "creem-signature": createHmac("sha256", "signing-secret").update(body).digest("hex") });
    const deps = { database: db, config, queue: runtime.queue };
    const received = await receiveCreemWebhook(deps, { body, headers });
    assert.equal(received.duplicate, false);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(received.id).first<{ status: string }>())?.status, "retry");
    assert.equal((await db.prepare("select status from payment_refund where id='refund_new'").first<{ status: string }>())?.status, "pending");
    assert.equal((await db.prepare("select status from payment_refund where id='refund_old'").first<{ status: string }>())?.status, "failed");
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id='charge'").first<{ refund_reserved: number }>())?.refund_reserved, 1200);
    await db.prepare("delete from payment_refund where id='refund_old'").run();
    const webhook = await db.prepare("select id from payment_webhook where provider_event_id='evt_refund'").first<{ id: string }>();
    assert.ok(webhook);
    await processCreemWebhook(deps, webhook.id, { fetch: fetchMock });
    assert.equal((await db.prepare("select status,provider_refund_id from payment_refund where id='refund_new'").first<{ status: string; provider_refund_id: string }>())?.status, "succeeded");
    assert.equal((await db.prepare("select provider_refund_id from payment_refund where id='refund_new'").first<{ provider_refund_id: string }>())?.provider_refund_id, "ref_123");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id='charge'").first(), { refunded_amount: 1200, refund_reserved: 0 });
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});
