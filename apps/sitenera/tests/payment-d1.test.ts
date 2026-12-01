import { matchesQueryPrefix } from "./query-shape.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { Miniflare } from "miniflare";
import { openCache } from "@platform/cache/standalone.ts";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { eventTables } from "@service/common/event/tables.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import type { EnqueueJobInput } from "@service/common/queue/model/contracts.ts";
import type { BaseAppContext } from "@service/common/app/context.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { definePaymentDriver, definePaymentRegistry } from "@service/common/payment/registry.ts";
import { createPaymentService } from "@service/common/payment/service.ts";
import { parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import { normalizeStripeRefund } from "@service/common/payment/drivers/stripe.ts";
import { handlers as reconciliationHandlers, retryOtherDriverOperations } from "@service/common/payment/reconciliation.ts";
import { reconcileStripeCheckout } from "@service/common/payment/checkout.ts";
import { createRefundService, recordRefundObservation } from "@service/common/payment/refund.ts";
import { createSubscriptionService, getSubscription, recordSubscriptionObservation, SubscriptionChangedError } from "@service/common/payment/subscription.ts";
import { paymentTables } from "@service/common/payment/tables.ts";
import { processStripeWebhook, receiveStripeWebhook } from "@service/common/payment/webhook.ts";

it("preserves webhook, refund, subscription and reconciliation invariants on local D1", async () => {
  const directory = await mkdtemp(join(tmpdir(), "payment-d1-"));
  const mf = new Miniflare({ workers: [{ config: { name: "payment-test", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const oldFetch = globalThis.fetch;
  try {
    const db = createWorkersD1Database(await mf.getD1Database("DB"));
    for (const statement of renderSqlSchema([...configTables, ...queueTables, ...eventTables, ...paymentTables]).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await db.prepare(statement).run();
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.stripe", { visibility: "private", value: { accountId: "acct_123", mode: "test", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); },
    } });
    const signedEvent = (id: string) => {
      const body = new TextEncoder().encode(JSON.stringify({ id, type: "charge.succeeded", livemode: false, data: { object: { id: "ch_d1" } } }));
      const signature = createHmac("sha256", "whsec_test").update("1700000000.").update(body).digest("hex");
      return { body, signature: `t=1700000000,v1=${signature}`, now: 1700000000000 };
    };
    const webhookDeps = { database: db, config, queue: runtime.queue };
    const [webhookA, webhookB] = await Promise.all([receiveStripeWebhook(webhookDeps, signedEvent("evt_d1")), receiveStripeWebhook(webhookDeps, signedEvent("evt_d1"))]);
    assert.equal(webhookA.id, webhookB.id);
    assert.deepEqual([webhookA.duplicate, webhookB.duplicate].sort(), [false, true]);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook where provider_event_id=?").bind("evt_d1").first<{ count: number }>())?.count, 1);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.process-webhook' and payload like ?").bind(`%${webhookA.id}%`).first<{ count: number }>())?.count, 1);
    const failingQueue = { ...runtime.queue, async prepare<T>(input: EnqueueJobInput<T>) {
      const plan = await runtime.queue.prepare(input);
      return { ...plan, statements: [...plan.statements, db.prepare("insert into payment_transition (id,object_id,version,event_key,created_at) values (?,null,1,?,?)").bind("forced_failure", "payment.test", "2026-01-01")] };
    } };
    await assert.rejects(() => receiveStripeWebhook({ ...webhookDeps, queue: failingQueue }, signedEvent("evt_rollback")));
    assert.equal(await db.prepare("select id from payment_webhook where provider_event_id=?").bind("evt_rollback").first(), null);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.process-webhook'").first<{ count: number }>())?.count, 1);
    const recoveredWebhook = await receiveStripeWebhook(webhookDeps, signedEvent("evt_rollback"));
    assert.equal(recoveredWebhook.duplicate, false);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,provider_checkout_id,return_url,cancel_url,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout_open", "stripe", "acct_123", "test", "member", "m1", "order", "o_open", JSON.stringify({ kind: "one_time", amount: { amount: 1000, currency: "USD" }, description: "Order" }), 1000, "USD", "unknown", "cs_open", "https://site.test/success", "https://site.test/cancel", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,object_id,status,created_at,updated_at) values (?,?,?,?,'checkout',?,?,?,?,'unknown',?,?)")
      .bind("op_open", "stripe", "acct_123", "test", "open-key", "fingerprint", "provider-key", "checkout_open", "2026-01-01", "2026-01-01").run();
    const session = { id: "cs_open", livemode: false, mode: "payment", status: "open", currency: "usd", amount_total: 1000,
      client_reference_id: "checkout_open", metadata: { checkout_id: "checkout_open" }, url: "https://checkout.stripe.com/pay/test",
      success_url: "https://site.test/success?payment_checkout=checkout_open", cancel_url: "https://site.test/cancel?payment_checkout=checkout_open" };
    const request = { account: "acct_123", mode: "test" as const, providerCheckoutId: session.id,
      reader: { async getCheckout() { return session; }, async getSubscription() { throw new Error("unexpected subscription"); } } };
    await reconcileStripeCheckout(webhookDeps, request);
    assert.deepEqual(await db.prepare("select status,url,version from payment_checkout where id=?").bind("checkout_open").first(), { status: "open", url: session.url, version: 2 });
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("op_open").first<{ status: string }>())?.status, "succeeded");
    await reconcileStripeCheckout(webhookDeps, request);
    assert.equal((await db.prepare("select version from payment_checkout where id=?").bind("checkout_open").first<{ version: number }>())?.version, 2);
    let releaseOpen!: () => void;
    let openStarted!: () => void;
    const openReadStarted = new Promise<void>((resolve) => { openStarted = resolve; });
    const delayedOpen = new Promise<void>((resolve) => { releaseOpen = resolve; });
    const olderObservation = reconcileStripeCheckout(webhookDeps, { ...request, reader: { ...request.reader,
      async getCheckout() { openStarted(); await delayedOpen; return session; } } });
    await openReadStarted;
    await reconcileStripeCheckout(webhookDeps, { ...request, reader: { ...request.reader,
      async getCheckout() { return { ...session, status: "complete", url: null }; } } });
    releaseOpen();
    await olderObservation;
    assert.deepEqual(await db.prepare("select status,version from payment_checkout where id=?").bind("checkout_open").first(), { status: "completed", version: 3 });
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.fake", { visibility: "private", value: { accountId: "fake_account", mode: "test", apiKey: "fake_key", enabled: true } });
    const keys: string[] = [];
    const source = (value: Readonly<Record<string, unknown>>) => ({ accountId: String(value.accountId), mode: value.mode === "live" ? "live" as const : "test" as const, apiKey: String(value.apiKey) });
    const registry = definePaymentRegistry({ drivers: [definePaymentDriver({ key: "fake", idempotencyWindowMs: 86400000, checkoutReplaySafety: "idempotent",
      capabilities: { oneTime: true, recurring: false, adHocAmount: true, trial: false, refund: "none", cancellation: [] },
      parseSourceSettings: source, parseCheckoutSettings(value) { return { ...source(value), enabled: value.enabled === true }; },
      async load() { return () => ({
        async getAccount() { return { id: "fake_account" }; },
        async createCheckout(input) { assert.equal(input.price.amount.currency, "USD"); keys.push(input.idempotencyKey); if (keys.length === 1) throw new Error("response lost"); return { id: "fake_checkout" }; },
        normalizeCheckout(result) { return { id: String(result.id), clientAction: { sdk: "fake-sdk", data: { test: true } } }; },
      }); },
    })] });
    const publicPayment = createPaymentService({ database: db, config, queue: runtime.queue, registry, app: {} as BaseAppContext, allowedOrigins: ["https://site.test"] });
    const publicRequest = { subject: { kind: "guest", id: "guest_d1" }, reference: { kind: "ticket", id: "guest_d1" }, purchase: { kind: "one_time" as const, amount: { amount: 1000, currency: "USD" }, description: "Ticket" }, driver: "fake", idempotencyKey: "public_d1", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel" };
    await config.delete("payment.currency");
    await assert.rejects(() => publicPayment.createCheckout(publicRequest), /Payment currency is not configured/);
    await assert.rejects(() => publicPayment.validateNewCheckout(publicRequest), /Payment currency is not configured/);
    assert.equal(keys.length, 0);
    await config.set("payment.currency", { visibility: "private", value: "usd" });
    const unknown = await publicPayment.createCheckout({ ...publicRequest, purchase: { ...publicRequest.purchase, amount: { amount: 1000, currency: "EUR" } } });
    assert.equal((await db.prepare("select currency from payment_checkout where id=?").bind(unknown.id).first<{currency:string}>())?.currency, "USD");
    assert.equal(unknown.status, "unknown");
    await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", unknown.id).run();
    await config.set("payment.currency", { visibility: "private", value: "EUR" });
    await retryOtherDriverOperations({ database: db, payment: publicPayment });
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    const resumed = await publicPayment.getCheckout(unknown.id);
    assert.deepEqual({ id: resumed?.id, status: resumed?.status }, { id: unknown.id, status: "open" });
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    let manualCalls = 0;
    const manualRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...registry.drivers[0]!, checkoutReplaySafety: "manual",
      async load() { return () => ({ async getAccount() { return { id: "fake_account" }; },
        async createCheckout() { manualCalls += 1; throw new Error("response lost"); },
        normalizeCheckout() { throw new Error("unexpected"); } }); },
    })] });
    const manualPayment = createPaymentService({ database: db, config, queue: runtime.queue, registry: manualRegistry, app: {} as BaseAppContext, allowedOrigins: ["https://site.test"] });
    const manualRequest = { ...publicRequest, idempotencyKey: "manual_d1" };
    const manualUnknown = await manualPayment.createCheckout(manualRequest);
    assert.equal(manualUnknown.status, "unknown");
    assert.equal((await manualPayment.createCheckout(manualRequest)).status, "unknown");
    await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", manualUnknown.id).run();
    await retryOtherDriverOperations({ database: db, payment: manualPayment });
    assert.equal(manualCalls, 1);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("manual_checkout", "fake", "fake_account", "test", "member", "m", "order", "o", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("manual_charge", "fake", "fake_account", "test", "manual_checkout", "remote_charge", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    let manualRefundCalls = 0;
    const manualRefund = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => 60000, refundReplaySafety: () => "manual", singleRefundPerCharge: () => true, parseSourceSettings: (_key, value) => source(value),
      async resolveDriver() { return { async getAccount() { return { id: "fake_account" }; }, async createRefund() { manualRefundCalls += 1; throw new Error("response lost"); }, normalizeRefund() { throw new Error("unexpected"); } }; } });
    const refundInput = { chargeId: "manual_charge", amount: { amount: 200, currency: "USD" }, idempotencyKey: "manual_refund_d1" };
    const manualRefundResult = await manualRefund.createRefund(refundInput);
    assert.equal(manualRefundResult.status, "unknown");
    assert.equal((await manualRefund.createRefund(refundInput)).status, "unknown");
    await assert.rejects(() => manualRefund.createRefund({ ...refundInput, idempotencyKey: "second_refund_d1" }), /only one refund/);
    assert.equal(manualRefundCalls, 1);
    await Promise.all([
      recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: manualRefundResult.id, providerRefundId: null, status: "succeeded" }),
      recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: manualRefundResult.id, providerRefundId: null, status: "succeeded" }),
    ]);
    await Promise.all([
      recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: manualRefundResult.id, providerRefundId: "ref_late", status: "succeeded" }),
      recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: manualRefundResult.id, providerRefundId: "ref_late", status: "succeeded" }),
    ]);
    assert.equal((await db.prepare("select provider_refund_id from payment_refund where id=?").bind(manualRefundResult.id).first<{ provider_refund_id: string }>())?.provider_refund_id, "ref_late");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id='manual_charge'").first(), { refunded_amount: 200, refund_reserved: 0 });
    assert.equal((await db.prepare("select count(*) as count from event_log where event_key='payment.refund.updated' and payload like ?").bind(`%${manualRefundResult.id}%`).first<{ count: number }>())?.count, 3);
    await assert.rejects(() => manualRefund.createRefund({ ...refundInput, idempotencyKey: "after_refund_d1" }), /only one refund/);
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("manual_subscription", "fake", "fake_account", "test", "manual_checkout", "remote_sub", "{}", "active", 0, 1, "2026-01-01", "2026-01-01").run();
    let manualCancelCalls = 0;
    const manualCancel = createSubscriptionService({ database: db, config, queue: runtime.queue, retryWindowMs: () => 60000, cancellationReplaySafety: () => "manual", parseSourceSettings: (_key, value) => source(value),
      async reconcileSubscription() { const value = await getSubscription(db, "manual_subscription"); if (!value) throw new Error("missing"); return value; },
      async resolveDriver() { return { async getAccount() { return { id: "fake_account" }; }, async getSubscription() { return {}; }, async cancelSubscription() { manualCancelCalls += 1; throw new Error("response lost"); } }; } });
    const cancelInput = { subscriptionId: "manual_subscription", when: "now" as const, idempotencyKey: "manual_cancel_d1" };
    await assert.rejects(() => manualCancel.cancelSubscription(cancelInput), /unknown/i);
    await assert.rejects(() => manualCancel.cancelSubscription(cancelInput), /unknown/i);
    assert.equal(manualCancelCalls, 1);
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.fake", { visibility: "private", value: { accountId: "fake_account", mode: "live", apiKey: "fake_key", enabled: true } });
    await assert.rejects(() => publicPayment.createCheckout(publicRequest), /idempotency key conflict/);
    assert.equal(keys.length, 2);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "stripe", "acct_123", "test", "member", "m1", "order", "o1", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge", "stripe", "acct_123", "test", "checkout", "ch_123", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const service = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs,
      parseSourceSettings: (_key, value) => parseStripeSourceSettings(value), async resolveDriver() { return {
        normalizeRefund: normalizeStripeRefund,
        async getAccount() { return { id: "acct_123" }; },
        async createRefund(input) { return { id: `re_${input.refundId}`, charge: input.chargeId, amount: input.amount, currency: "usd", status: "pending" }; },
      }; } });
    const attempts = await Promise.allSettled(["one", "two"].map((idempotencyKey) => service.createRefund({ chargeId: "charge", amount: { amount: 700, currency: "USD" }, idempotencyKey })));
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    const successful = attempts.find((attempt) => attempt.status === "fulfilled");
    assert.ok(successful && successful.status === "fulfilled");
    const refund = successful.value;
    assert.equal(refund.status, "pending");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("charge").first(), { refunded_amount: 0, refund_reserved: 700 });
    const observed = { refundId: refund.id, providerRefundId: `re_${refund.id}`, status: "succeeded" as const };
    await Promise.all([recordRefundObservation({ database: db, queue: runtime.queue }, observed), recordRefundObservation({ database: db, queue: runtime.queue }, observed)]);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("charge").first(), { refunded_amount: 700, refund_reserved: 0 });
    assert.equal((await db.prepare("select status from payment_operation where object_id=? and kind='refund'").bind(refund.id).first<{ status: string }>())?.status, "succeeded");
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(refund.id).first<{ count: number }>())?.count, 3);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event' and payload like ?").bind(`%${refund.id}%`).first<{ count: number }>())?.count, 3);
    const pending = await service.createRefund({ chargeId: "charge", amount: { amount: 200, currency: "USD" }, idempotencyKey: "later" });
    await db.prepare("update payment_refund set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", pending.id).run();
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith(`/refunds/re_${pending.id}`)) return Response.json({ id: `re_${pending.id}`, charge: "ch_123", amount: 200, currency: "usd", status: "succeeded", metadata: { refund_id: pending.id } });
      throw new Error("Unexpected Stripe request");
    };
    const isolatedDatabase = { batch: db.batch.bind(db), prepare(query: string) {
      if (matchesQueryPrefix(query, "select id from payment_webhook where")) throw new Error("webhook query unavailable");
      return db.prepare(query);
    } };
    const scheduled = reconciliationHandlers.get("job:payment.reconcile-stripe-refunds");
    assert.ok(scheduled);
    const handler = await scheduled.create({ get(name: string) {
      if (name === "database") return isolatedDatabase;
      if (name === "config") return config;
      if (name === "queue") return runtime.queue;
      if (name === "payment") return { async processWebhook() {}, async reconcileDrivers() {} };
      throw new Error(`Unexpected capability ${name}`);
    } });
    await handler({ scheduledAt: new Date().toISOString() }, {});
    assert.equal((await service.getRefund(pending.id))?.status, "succeeded");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("charge").first(), { refunded_amount: 900, refund_reserved: 0 });
    const offer = { key: "pro", version: 1, kind: "recurring", amount: { amount: 1000, currency: "USD" }, description: "Pro", interval: "month" };
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("subscription_checkout", "stripe", "acct_123", "test", "member", "m1", "membership", "membership_1", JSON.stringify(offer), 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    const observation = { driver: "stripe", account: "acct_123", mode: "test" as const, providerSubscriptionId: "sub_123", checkoutId: "subscription_checkout", expectedVersion: 0,
      status: "active" as const, cancelAtPeriodEnd: false, trialEnd: null, currentPeriodEnd: null };
    const subscription = await recordSubscriptionObservation({ database: db, queue: runtime.queue }, observation);
    await assert.rejects(() => recordSubscriptionObservation({ database: db, queue: runtime.queue }, { ...observation, providerSubscriptionId: "sub_duplicate" }), (error: unknown) => error instanceof SubscriptionChangedError);
    for (const when of ["period_end", "now"] as const) {
      await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,object_id,status,created_at,updated_at) values (?,?,?,?,'cancel',?,?,?,?, 'unknown',?,?)")
        .bind(`cancel_${when}`, "stripe", "acct_123", "test", `cancel_key_${when}`, JSON.stringify([subscription.id, when, null]), `provider_${when}`, subscription.id, "2026-01-01", "2026-01-01").run();
    }
    const periodEnd = { ...observation, expectedVersion: 1, cancelAtPeriodEnd: true };
    const concurrent = await Promise.allSettled([recordSubscriptionObservation({ database: db, queue: runtime.queue }, periodEnd), recordSubscriptionObservation({ database: db, queue: runtime.queue }, periodEnd)]);
    assert.equal(concurrent.filter((item) => item.status === "fulfilled").length, 1);
    const rejected = concurrent.find((item) => item.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected" && rejected.reason instanceof SubscriptionChangedError);
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("cancel_period_end").first<{ status: string }>())?.status, "succeeded");
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("cancel_now").first<{ status: string }>())?.status, "unknown");
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(subscription.id).first<{ count: number }>())?.count, 2);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event' and payload like ?").bind(`%${subscription.id}%`).first<{ count: number }>())?.count, 2);
    await recordSubscriptionObservation({ database: db, queue: runtime.queue }, { ...observation, expectedVersion: 2, status: "canceled" });
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("cancel_now").first<{ status: string }>())?.status, "succeeded");
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(subscription.id).first<{ count: number }>())?.count, 3);
  } finally {
    globalThis.fetch = oldFetch;
    await transport.close?.();
    await mf.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
