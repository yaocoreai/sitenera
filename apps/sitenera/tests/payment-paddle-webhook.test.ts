import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
import { receivePaddleWebhook, processPaddleWebhook, reconcilePaddlePayments } from "@service/common/payment/drivers/paddle-notifications.ts";
import { reconcilePaddleSubscription } from "@service/common/payment/drivers/paddle-subscription.ts";
import { reconcilePaddleTransaction } from "@service/common/payment/drivers/paddle-reconcile.ts";
import { parsePaddleCheckoutSettings } from "@service/common/payment/drivers/paddle-config.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("verifies and durably processes a Paddle transaction, and rejects conflicting event IDs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paddle-webhook-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const account = `ntfset_${"a".repeat(26)}`;
    const transaction = `txn_${"b".repeat(26)}`;
    const eventId = `evt_${"c".repeat(26)}`;
    const secret = `pdl_ntfset_${"a".repeat(26)}_${"s".repeat(32)}`;
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.driver.paddle", { visibility: "private", value: { enabled: true, mode: "test", accountId: account, apiKey: "secret", webhookSecret: secret, checkoutPage: "https://shop.example/buy", taxCategory: "saas", clientToken: `test_${"t".repeat(27)}` } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let correct = false;
    const fetchMock: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === `/notification-settings/${account}`) return Response.json({ data: { id: account, type: "url" } });
      if (path === `/transactions/${transaction}`) return Response.json({ data: { id: transaction, status: "completed", currency_code: "USD", custom_data: { checkout_id: "local", success_url: "https://shop.example/return?payment_checkout=local" },
        items: [{ quantity: 1, price: { tax_mode: "internal", unit_price: { amount: "1200", currency_code: "USD" }, billing_cycle: null, trial_period: null } }], details: { totals: { grand_total: correct ? "1200" : "1300" } } } });
      throw new Error("Unexpected Paddle request");
    };
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: (id: string) => processPaddleWebhook({ database: db, config, queue: runtime.queue }, id, { fetch: fetchMock }) }; throw new Error(`Unexpected capability ${name}`); },
    } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,return_url,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("local", "paddle", account, "test", "member", "member", "order", "order", '{"kind":"one_time"}', 1200, "USD", "unknown", 1, "https://shop.example/return", at, at).run();
    const timestamp = Math.floor(Date.now() / 1000);
    const body = new TextEncoder().encode(JSON.stringify({ event_id: eventId, event_type: "transaction.completed", data: { id: transaction } }));
    const sign = (bytes: Uint8Array) => createHmac("sha256", secret).update(`${timestamp}:`).update(bytes).digest("hex");
    const deps = { database: db, config, queue: runtime.queue };
    const guarded = { settings: { accountId: account, mode: "test" as const }, transactionId: transaction, getTransaction: async () => ({ id: transaction, subscription_id: "sub-other", custom_data: { checkout_id: "local", success_url: "https://shop.example/return?payment_checkout=local" } }) };
    await assert.rejects(() => reconcilePaddleTransaction(deps, { ...guarded, expectedCheckoutId: "other" }), /not linked/);
    await assert.rejects(() => reconcilePaddleTransaction(deps, { ...guarded, expectedCheckoutId: "local", expectedSubscriptionId: "sub-expected" }), /not linked/);
    await assert.rejects(() => reconcilePaddleTransaction(deps, { ...guarded, expectedCheckoutId: "local", expectedKind: "recurring" }), /purchase mismatch/);
    assert.deepEqual(await db.prepare("select provider_checkout_id,status from payment_checkout where id='local'").first(), { provider_checkout_id: null, status: "unknown" });
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    await assert.rejects(() => receivePaddleWebhook(deps, { body, headers: new Headers({ "paddle-signature": "bad" }) }), /timestamp/);
    const headers = new Headers({ "paddle-signature": `ts=${timestamp};h1=${sign(body)}` });
    const first = await receivePaddleWebhook(deps, { body, headers });
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(first.id).first<{ status: string }>())?.status, "retry");
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    correct = true;
    await processPaddleWebhook(deps, first.id, { fetch: fetchMock });
    assert.deepEqual(await db.prepare("select provider_charge_id,status,amount from payment_charge").first(), { provider_charge_id: transaction, status: "succeeded", amount: 1200 });
    assert.equal((await db.prepare("select status from payment_checkout where id='local'").first<{ status: string }>())?.status, "completed");
    assert.equal((await receivePaddleWebhook(deps, { body, headers })).duplicate, true);
    const conflict = new TextEncoder().encode(JSON.stringify({ event_id: eventId, event_type: "transaction.completed", data: { id: `txn_${"d".repeat(26)}` } }));
    await assert.rejects(() => receivePaddleWebhook(deps, { body: conflict, headers: new Headers({ "paddle-signature": `ts=${timestamp};h1=${sign(conflict)}` }) }), /Conflicting/);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("reconciles a verified trial subscription and rejects changed recurring prices", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paddle-subscription-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const account = `ntfset_${"a".repeat(26)}`, transaction = `txn_${"b".repeat(26)}`, subscription = `sub_${"c".repeat(26)}`, renewal = `txn_${"d".repeat(26)}`;
    const paidTransaction = `txn_${"e".repeat(26)}`, paidSubscription = `sub_${"f".repeat(26)}`;
    const configValue = { enabled: true, mode: "test", accountId: account, apiKey: "secret", webhookSecret: `pdl_ntfset_${"a".repeat(26)}_${"s".repeat(32)}`, checkoutPage: "https://shop.example/buy", taxCategory: "saas", clientToken: `test_${"t".repeat(27)}` };
    const settings = parsePaddleCheckoutSettings(configValue);
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.driver.paddle", { visibility: "private", value: configValue });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); } } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,return_url,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("local", "paddle", account, "test", "member", "member", "order", "order", '{"kind":"recurring","interval":"month","trialDays":7}', 1200, "USD", "open", 1, transaction, "https://shop.example/return", at, at).run();
    let amount = "1200", remoteStatus = "trialing", deferSubscription = false, renewalSubscription = subscription, includeBadTransaction = false, paginate = false;
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; }), started = new Promise<void>((resolve) => { entered = resolve; });
    const price = () => ({ tax_mode: "internal", unit_price: { amount, currency_code: "USD" }, billing_cycle: { interval: "month", frequency: 1 }, trial_period: { interval: "day", frequency: 7, unit_price: null, unit_price_overrides: [] } });
    const fetchMock: typeof fetch = async (url) => {
      const parsedUrl = new URL(String(url)), path = parsedUrl.pathname;
      if (path === `/notification-settings/${account}`) return Response.json({ data: { id: account, type: "url" } });
      if (path === `/transactions/${paidTransaction}`) return Response.json({ data: { id: paidTransaction, subscription_id: paidSubscription, status: "completed", currency_code: "USD", custom_data: { checkout_id: "paid", success_url: "https://shop.example/return?payment_checkout=paid" }, items: [{ quantity: 1, price: { ...price(), trial_period: null } }], details: { totals: { grand_total: "1200" } } } });
      if (path === `/subscriptions/${paidSubscription}`) return Response.json({ data: { id: paidSubscription, status: "active", currency_code: "USD", custom_data: { checkout_id: "paid" }, current_billing_period: { ends_at: "2027-02-08T00:00:00Z" }, billing_cycle: { interval: "month", frequency: 1 }, scheduled_change: null, items: [{ quantity: 1, recurring: true, price: { ...price(), trial_period: null } }] } });
      if (path === `/transactions/${transaction}`) return Response.json({ data: { id: transaction, subscription_id: subscription, status: "completed", currency_code: "USD", custom_data: { checkout_id: "local", success_url: "https://shop.example/return?payment_checkout=local" }, items: [{ quantity: 1, price: price() }], details: { totals: { grand_total: "0" } } } });
      if (path === `/transactions/${renewal}`) return Response.json({ data: { id: renewal, subscription_id: renewalSubscription, origin: "subscription_recurring", status: "completed", currency_code: "USD", items: [{ quantity: 1, price: price() }], details: { totals: { grand_total: "1200" } } } });
      if (path === "/transactions") {
        const firstPage = !parsedUrl.searchParams.has("after"), hasMore = paginate && firstPage;
        return Response.json({ data: [...(includeBadTransaction && firstPage ? [{ id: "invalid", subscription_id: subscription, origin: "subscription_recurring", status: "completed" }] : []), ...(!hasMore ? [{ id: renewal, subscription_id: subscription, origin: "subscription_recurring", status: "completed" }] : [])], meta: { pagination: { has_more: hasMore, next: `https://sandbox-api.paddle.com/transactions?after=${renewal}` } } });
      }
      if (path === `/subscriptions/${subscription}`) {
        const data = { id: subscription, status: remoteStatus, currency_code: "USD", custom_data: { checkout_id: "local" }, current_billing_period: { ends_at: "2027-01-08T00:00:00Z" }, billing_cycle: { interval: "month", frequency: 1 }, scheduled_change: null, items: [{ quantity: 1, recurring: true, price: price() }] };
        if (deferSubscription) { deferSubscription = false; entered(); await waiting; }
        return Response.json({ data });
      }
      throw new Error("Unexpected Paddle request");
    };
    const deps = { database: db, queue: runtime.queue };
    await assert.rejects(() => reconcilePaddleSubscription(deps, { settings, subscriptionId: subscription, expectedCheckoutId: "other", fetch: fetchMock }), /association mismatch/);
    assert.equal((await db.prepare("select count(*) as count from payment_subscription").first<{ count: number }>())?.count, 0);
    const result = await reconcilePaddleSubscription(deps, { settings, subscriptionId: subscription, fetch: fetchMock });
    assert.equal(result.status, "trialing");
    assert.equal(result.checkoutId, "local");
    assert.equal((await db.prepare("select status from payment_checkout where id='local'").first<{ status: string }>())?.status, "completed");
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    deferSubscription = true;
    const stale = reconcilePaddleSubscription(deps, { settings, subscriptionId: subscription, fetch: fetchMock });
    await started;
    remoteStatus = "active";
    assert.equal((await reconcilePaddleSubscription(deps, { settings, subscriptionId: subscription, fetch: fetchMock })).status, "active");
    release();
    await assert.rejects(stale, /subscription changed during reconciliation/);
    const reconcileAt = Date.now();
    renewalSubscription = paidSubscription;
    await assert.rejects(() => reconcilePaddlePayments({ ...deps, config }, reconcileAt, { fetch: fetchMock }), /Paddle reconciliation failed/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    renewalSubscription = subscription;
    includeBadTransaction = true;
    await assert.rejects(() => reconcilePaddlePayments({ ...deps, config }, reconcileAt + 16 * 60_000, { fetch: fetchMock }), /Paddle reconciliation failed/);
    assert.deepEqual(await db.prepare("select provider_charge_id,amount,status from payment_charge").first(), { provider_charge_id: renewal, amount: 1200, status: "succeeded" });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription where provider_subscription_id=?").bind(subscription).first<{ reconcile_error: string }>())?.reconcile_error, "One or more Paddle transactions require reconciliation");
    includeBadTransaction = false;
    await reconcilePaddlePayments({ ...deps, config }, reconcileAt + 32 * 60_000, { fetch: fetchMock });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription where provider_subscription_id=?").bind(subscription).first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    paginate = true;
    includeBadTransaction = true;
    await assert.rejects(() => reconcilePaddlePayments({ ...deps, config }, reconcileAt + 48 * 60_000, { fetch: fetchMock }), /Paddle reconciliation failed/);
    assert.deepEqual(await db.prepare("select reconcile_cursor,reconcile_pass_error from payment_subscription where provider_subscription_id=?").bind(subscription).first(), { reconcile_cursor: renewal, reconcile_pass_error: 1 });
    includeBadTransaction = false;
    await reconcilePaddlePayments({ ...deps, config }, reconcileAt + 64 * 60_000, { fetch: fetchMock });
    assert.deepEqual(await db.prepare("select reconcile_cursor,reconcile_pass_error,reconcile_error from payment_subscription where provider_subscription_id=?").bind(subscription).first(), { reconcile_cursor: null, reconcile_pass_error: 0, reconcile_error: "One or more Paddle transactions require reconciliation" });
    await reconcilePaddlePayments({ ...deps, config }, reconcileAt + 80 * 60_000, { fetch: fetchMock });
    await reconcilePaddlePayments({ ...deps, config }, reconcileAt + 96 * 60_000, { fetch: fetchMock });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription where provider_subscription_id=?").bind(subscription).first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,return_url,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("paid", "paddle", account, "test", "member", "member", "order", "paid-order", '{"kind":"recurring","interval":"month"}', 1200, "USD", "open", 1, paidTransaction, "https://shop.example/return", at, at).run();
    await reconcilePaddleSubscription(deps, { settings, subscriptionId: paidSubscription, fetch: fetchMock });
    await reconcilePaddleSubscription(deps, { settings, subscriptionId: paidSubscription, fetch: fetchMock });
    assert.deepEqual((await db.prepare("select provider_charge_id,amount,status from payment_charge where checkout_id='paid'").all()).results, [{ provider_charge_id: paidTransaction, amount: 1200, status: "succeeded" }]);
    amount = "1300";
    await assert.rejects(() => reconcilePaddleSubscription(deps, { settings, subscriptionId: subscription, fetch: fetchMock }), /price mismatch/);
  } finally { await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});
