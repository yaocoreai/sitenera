import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { createRefundService, recordRefundObservation } from "@service/common/payment/refund.ts";
import { normalizeStripeRefund } from "@service/common/payment/drivers/stripe.ts";
import { handlers as reconciliationHandlers, reconcilePendingRefunds, retryPaymentRefunds } from "@service/common/payment/reconciliation.ts";
import { processStripeWebhook, receiveStripeWebhook } from "@service/common/payment/webhook.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseRefundReconciliation(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Unexpected external request in refund test"); };
  try {
    await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_refund", apiKey: "sk_test_secret" }, visibility: "private" });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unknown ${name}`); },
    } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-checkout", "stripe", "acct_refund", "test", "guest", subjectId, "order", "o_1", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-reconcile-charge", "stripe", "acct_refund", "test", "refund-checkout", "ch_refund123", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const keys: string[] = [];
    let calls = 0;
    const service = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (_key, value) => parseStripeSourceSettings(value), resolveDriver: async () => ({
      normalizeRefund: normalizeStripeRefund,
      async getAccount() { return { id: "acct_refund" }; },
      async getCheckout() { throw new Error("unexpected checkout read"); },
      async createRefund(input) {
        calls += 1;
        keys.push(input.idempotencyKey);
        assert.ok(await db.prepare("select id from payment_refund where id=?").bind(input.refundId).first());
        if (calls === 1) throw new Error("timeout");
        return { id: `re_${input.refundId}`, charge: input.chargeId, amount: input.amount, currency: "usd", status: calls === 2 ? "succeeded" : "pending" };
      },
    }) });
    const firstInput = { chargeId: "refund-reconcile-charge", amount: { amount: 400, currency: "USD" }, idempotencyKey: "refund-1" };
    const queueCount = async () => Number((await db.prepare("select count(*) as n from queue_job_records where job_key='payment.publish-event'").first<{n: number}>())?.n);
    const originalCount = await queueCount();
    const unknown = await service.createRefund(firstInput);
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.version, 2);
    const initialTransitions = await db.prepare("select version from payment_transition where object_id=? and event_key='payment.refund.updated' order by version").bind(unknown.id).all<{ version: number }>();
    assert.deepEqual(initialTransitions.results.map((item) => item.version), [1, 2]);
    assert.equal(await queueCount(), originalCount + 2);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refund_reserved: number }>())?.refund_reserved, 400);
    await db.prepare("update payment_operation set updated_at=? where object_id=? and kind='refund'").bind("2020-01-01T00:00:00.000Z", unknown.id).run();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_refund" });
      if (path.endsWith("/refunds")) {
        keys.push(new Headers(options?.headers).get("idempotency-key")!);
        return Response.json({ id: `re_${unknown.id}`, charge: "ch_refund123", amount: 400, currency: "usd", status: "succeeded" });
      }
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    let driverError = "driver reconciliation failed";
    const refundJob = reconciliationHandlers.get("job:payment.retry-stripe-refunds");
    assert.ok(refundJob);
    const scheduled = reconciliationHandlers.get("schedule:payment.reconcile-webhooks");
    assert.ok(scheduled);
    const capabilities = { get(name: string) {
      if (name === "database") return db;
      if (name === "config") return config;
      if (name === "queue") return runtime.queue;
      if (name === "payment") return { async reconcileDrivers() { throw new Error(driverError); } };
      throw new Error(`Unexpected capability ${name}`);
    } };
    const handler = await scheduled.create(capabilities);
    const retry = await refundJob.create(capabilities);
    try {
      await assert.rejects(() => handler({ scheduledAt: new Date().toISOString(), triggerSource: "manual" }, {}), /Payment reconciliation failed/);
      assert.equal(keys.length, 1);
      await retry({ scheduledAt: new Date().toISOString() }, {});
      driverError = "Too many subrequests: sensitive internal details";
      await assert.rejects(() => handler({ scheduledAt: new Date().toISOString(), triggerSource: "manual" }, {}), /^Error: Payment reconciliation exceeded resource limits$/);
    }
    finally { globalThis.fetch = originalFetch; }
    calls += 1;
    const succeeded = await service.getRefund(unknown.id);
    assert.ok(succeeded);
    assert.equal(succeeded.id, unknown.id);
    assert.equal(succeeded.status, "succeeded");
    assert.equal(succeeded.version, 3);
    assert.equal((await service.getRefund(unknown.id))?.version, 3);
    assert.equal(keys[0], keys[1]);
    assert.equal((await db.prepare("select refunded_amount from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refunded_amount: number }>())?.refunded_amount, 400);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refund_reserved: number }>())?.refund_reserved, 0);
    await recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: succeeded.id, providerRefundId: `re_${succeeded.id}`, status: "succeeded" });
    assert.equal((await db.prepare("select refunded_amount from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refunded_amount: number }>())?.refunded_amount, 400);
    await assert.rejects(() => service.createRefund({ ...firstInput, amount: { amount: 401, currency: "USD" } }), /idempotency key conflict/);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_other_scope", "stripe", "acct_other", "test", "member", "m_2", "order", "o_2", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge_other_scope", "stripe", "acct_other", "test", "co_other_scope", "ch_other", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_other", apiKey: "sk_test_secret" }, visibility: "private" });
    await assert.rejects(() => service.createRefund({ ...firstInput, chargeId: "charge_other_scope" }), /idempotency key conflict/);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("charge_other_scope").first<{ refund_reserved: number }>())?.refund_reserved, 0);
    await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_refund", apiKey: "sk_test_secret" }, visibility: "private" });
    const concurrent = await Promise.allSettled([
      service.createRefund({ chargeId: "refund-reconcile-charge", amount: { amount: 400, currency: "USD" }, idempotencyKey: "refund-2" }),
      service.createRefund({ chargeId: "refund-reconcile-charge", amount: { amount: 400, currency: "USD" }, idempotencyKey: "refund-3" }),
    ]);
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(concurrent.filter((result) => result.status === "rejected").length, 1);
    const pending = concurrent.find((result) => result.status === "fulfilled");
    assert.ok(pending && pending.status === "fulfilled");
    assert.equal(pending.value.status, "pending");
    await db.prepare("update payment_refund set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", pending.value.id).run();
    const previousFetch = globalThis.fetch;
    let observedAmount = 401;
    let networkFailure = false;
    let platformFailure = false;
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_refund" });
      if (platformFailure) throw new Error("Too many subrequests: sensitive internal details");
      if (networkFailure) throw new Error("sensitive provider connection details");
      if (path.endsWith(`/refunds/re_${pending.value.id}`)) return Response.json({ id: `re_${pending.value.id}`, charge: "ch_refund123", amount: observedAmount, currency: "usd", status: "failed", metadata: { refund_id: pending.value.id } });
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    try {
      await reconcilePendingRefunds({ database: db, config, queue: runtime.queue });
      assert.equal((await service.getRefund(pending.value.id))?.status, "pending");
      assert.equal((await db.prepare("select error from payment_operation where object_id=? and kind='refund'").bind(pending.value.id).first<{ error: string | null }>())?.error, "Stripe refund does not match local payment");
      assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refund_reserved: number }>())?.refund_reserved, 400);
      networkFailure = true;
      await db.prepare("update payment_refund set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", pending.value.id).run();
      await reconcilePendingRefunds({ database: db, config, queue: runtime.queue });
      assert.equal((await db.prepare("select error from payment_operation where object_id=? and kind='refund'").bind(pending.value.id).first<{ error: string | null }>())?.error, "Payment refund reconciliation failed");
      assert.equal((await service.getRefund(pending.value.id))?.status, "pending");
      platformFailure = true;
      await db.prepare("update payment_refund set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", pending.value.id).run();
      await assert.rejects(() => reconcilePendingRefunds({ database: db, config, queue: runtime.queue }), /^Error: Payment reconciliation exceeded resource limits$/);
      platformFailure = false;
      networkFailure = false;
      observedAmount = 400;
      await db.prepare("update payment_refund set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", pending.value.id).run();
      await reconcilePendingRefunds({ database: db, config, queue: runtime.queue });
    } finally { globalThis.fetch = previousFetch; }
    assert.equal((await service.getRefund(pending.value.id))?.status, "failed");
    assert.equal((await db.prepare("select error from payment_operation where object_id=? and kind='refund'").bind(pending.value.id).first<{ error: string | null }>())?.error, null);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refund_reserved: number }>())?.refund_reserved, 0);
    const remaining = await service.createRefund({ chargeId: "refund-reconcile-charge", idempotencyKey: "refund-rest" });
    assert.equal(remaining.amount.amount, 600);
    await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_refund", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
    const eventBody = new TextEncoder().encode(JSON.stringify({ id: "evt_refund", type: "refund.updated", livemode: false, data: { object: { id: `re_${remaining.id}` } } }));
    const signature = createHmac("sha256", "whsec_test").update("1700000000.").update(eventBody).digest("hex");
    const deps = { database: db, config, queue: runtime.queue };
    const event = await receiveStripeWebhook(deps, { body: eventBody, signature: `t=1700000000,v1=${signature}`, now: 1700000000000 });
    const reader = {
      async getAccount() { return { id: "acct_refund" }; },
      async getCheckout() { throw new Error("unexpected checkout read"); },
      async getCharge() { throw new Error("unexpected charge read"); },
      async getPaymentIntent() { throw new Error("unexpected intent read"); },
      async getSubscription() { throw new Error("unexpected subscription read"); },
      async getInvoice() { throw new Error("unexpected invoice read"); },
      async getInvoicePayment() { throw new Error("unexpected invoice payment read"); },
      async listInvoicePayments() { throw new Error("unexpected invoice payments read"); },
      async getRefund() { return { id: `re_${remaining.id}`, charge: "ch_refund123", amount: 600, currency: "usd", status: "succeeded", metadata: { refund_id: remaining.id } }; },
    };
    for (const mismatch of [{ amount: 599 }, { currency: "eur" }, { charge: "ch_other" }, { livemode: true }]) {
      const badReader = { ...reader, async getRefund() { return { ...await reader.getRefund(), ...mismatch }; } };
      await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => badReader }, event.id), /Provider refund response is invalid or mismatched/);
      assert.equal((await db.prepare("select error from payment_webhook where id=?").bind(event.id).first<{ error: string }>())?.error, "Provider refund response is invalid or mismatched");
      assert.equal((await service.getRefund(remaining.id))?.status, "pending");
      assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refund_reserved: number }>())?.refund_reserved, 600);
    }
    await processStripeWebhook({ ...deps, createReader: () => reader }, event.id);
    assert.equal((await service.getRefund(remaining.id))?.status, "succeeded");
    assert.equal((await db.prepare("select refunded_amount from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refunded_amount: number }>())?.refunded_amount, 1000);
    const conflictingBody = new TextEncoder().encode(JSON.stringify({ id: "evt_conflict", type: "refund.failed", livemode: false, data: { object: { id: `re_${remaining.id}` } } }));
    const conflictingSignature = createHmac("sha256", "whsec_test").update("1700000000.").update(conflictingBody).digest("hex");
    const conflictEvent = await receiveStripeWebhook(deps, { body: conflictingBody, signature: `t=1700000000,v1=${conflictingSignature}`, now: 1700000000000 });
    const beforeConflict = (await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(remaining.id).first<{ count: number }>())!.count;
    const conflictingReader = { ...reader, async getRefund() { return { ...await reader.getRefund(), status: "failed" }; } };
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => conflictingReader }, conflictEvent.id), /Refund terminal status conflicts with provider/);
    const conflictingWebhook = await db.prepare("select status,error from payment_webhook where id=?").bind(conflictEvent.id).first<{ status: string; error: string }>();
    assert.equal(conflictingWebhook?.status, "retry");
    assert.equal(conflictingWebhook?.error, "Refund terminal status conflicts with provider");
    const failingReader = { ...reader, async getRefund(): Promise<never> { throw new Error("sk_test_sensitive provider details"); } };
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => failingReader }, conflictEvent.id), /^Error: Payment webhook processing failed$/);
    assert.equal((await db.prepare("select error from payment_webhook where id=?").bind(conflictEvent.id).first<{ error: string }>())?.error, "Payment webhook processing failed");
    assert.equal((await service.getRefund(remaining.id))?.status, "succeeded");
    assert.equal((await db.prepare("select refunded_amount from payment_charge where id=?").bind("refund-reconcile-charge").first<{ refunded_amount: number }>())?.refunded_amount, 1000);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(remaining.id).first<{ count: number }>())?.count, beforeConflict);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-reconcile-charge2", "stripe", "acct_refund", "test", "refund-checkout", "ch_456", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const full = { chargeId: "refund-reconcile-charge2", idempotencyKey: "same-full-refund" };
    const jobsBeforeFull = (await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event'").first<{ count: number }>())!.count;
    const [fullA, fullB] = await Promise.all([service.createRefund(full), service.createRefund(full)]);
    assert.equal(fullA.id, fullB.id);
    assert.equal(fullA.amount.amount, 1000);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge2").first<{ refund_reserved: number }>())?.refund_reserved, 1000);
    const beforeTransitions = (await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(fullA.id).first<{ count: number }>())!.count;
    const beforeJobs = (await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event'").first<{ count: number }>())!.count;
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=? and version=1").bind(fullA.id).first<{ count: number }>())?.count, 1);
    assert.equal(beforeJobs - jobsBeforeFull, beforeTransitions);
    const observation = { refundId: fullA.id, providerRefundId: `re_${fullA.id}`, status: "succeeded" as const };
    await Promise.all([
      recordRefundObservation({ database: db, queue: runtime.queue }, observation),
      recordRefundObservation({ database: db, queue: runtime.queue }, observation),
    ]);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge2").first(), { refunded_amount: 1000, refund_reserved: 0 });
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(fullA.id).first<{ count: number }>())?.count, beforeTransitions + 1);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event'").first<{ count: number }>())?.count, beforeJobs + 1);
    await assert.rejects(() => recordRefundObservation({ database: db, queue: runtime.queue }, { ...observation, status: "pending" }), /conflicting terminal status/);
    assert.equal((await service.getRefund(fullA.id))?.status, "succeeded");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge2").first(), { refunded_amount: 1000, refund_reserved: 0 });
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(fullA.id).first<{ count: number }>())?.count, beforeTransitions + 1);

    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-reconcile-charge4", "stripe", "acct_refund", "test", "refund-checkout", "ch_abc", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const conflicting = await service.createRefund({ chargeId: "refund-reconcile-charge4", amount: { amount: 500, currency: "USD" }, idempotencyKey: "conflicting-observations" });
    const competing = await Promise.allSettled([
      recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: conflicting.id, providerRefundId: `re_${conflicting.id}`, status: "succeeded" }),
      recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: conflicting.id, providerRefundId: `re_${conflicting.id}`, status: "failed" }),
    ]);
    assert.equal(competing.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(competing.filter((result) => result.status === "rejected").length, 1);
    const finalRefund = await service.getRefund(conflicting.id);
    const finalCharge = await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge4").first<{ refunded_amount: number; refund_reserved: number }>();
    assert.ok(finalRefund && finalCharge);
    assert.equal(finalCharge.refund_reserved, 0);
    assert.equal(finalCharge.refunded_amount, finalRefund.status === "succeeded" ? 500 : 0);

    await config.set("payment.driver.fake", { visibility: "private", value: { token: "fake-token" } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_fake", "fake", "fake-account", "test", "guest", subjectId, "order", "o_1", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-reconcile-charge5", "fake", "fake-account", "test", "co_fake", "ch_fake", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    let fakeCalls = 0;
    const fake = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (key, value) => {
      assert.equal(key, "fake");
      if (value.token !== "fake-token") throw new Error("Invalid fake config");
      return { accountId: "fake-account", mode: "test", apiKey: "fake-token" };
    }, resolveDriver: async () => ({
      async getAccount() { return { id: "fake-account" }; },
      async createRefund(request) { fakeCalls += 1; return { reference: request.refundId, settled: true }; },
      normalizeRefund(response, expected) {
        assert.equal(expected.chargeId, "ch_fake");
        assert.equal(expected.amount, 300);
        return { id: String(response.reference), status: response.settled ? "succeeded" : "pending" };
      },
    }) });
    const fakeInput = { chargeId: "refund-reconcile-charge5", amount: { amount: 300, currency: "USD" }, idempotencyKey: "fake-refund" };
    const fakeResult = await fake.createRefund(fakeInput);
    assert.equal(fakeResult.status, "succeeded");
    assert.equal((await fake.createRefund(fakeInput)).id, fakeResult.id);
    assert.equal(fakeCalls, 1);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge5").first(), { refunded_amount: 300, refund_reserved: 0 });
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-reconcile-charge6", "fake", "fake-account", "test", "co_fake", "ch_fake2", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    let refundWindow = 60_000;
    let uncertainCalls = 0;
    const uncertain = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => refundWindow,
      parseSourceSettings: () => ({ accountId: "fake-account", mode: "test", apiKey: "fake-token" }), resolveDriver: async () => ({
        async getAccount() { return { id: "fake-account" }; },
        async createRefund() { uncertainCalls += 1; throw new Error("unknown provider outcome"); },
        normalizeRefund() { throw new Error("unexpected response"); },
      }) });
    const uncertainInput = { chargeId: "refund-reconcile-charge6", amount: { amount: 250, currency: "USD" }, idempotencyKey: "expired-refund" };
    const uncertainRefund = await uncertain.createRefund(uncertainInput);
    assert.equal(uncertainRefund.status, "unknown");
    const limitedRefund = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs,
      parseSourceSettings: () => ({ accountId: "fake-account", mode: "test", apiKey: "fake-token" }), resolveDriver: async () => ({
        async getAccount() { throw new Error("Too many subrequests: sensitive detail"); },
        async createRefund() { throw new Error("unexpected refund"); }, normalizeRefund() { throw new Error("unexpected response"); },
      }) });
    await assert.rejects(() => limitedRefund.createRefund({ chargeId: "refund-reconcile-charge6", amount: { amount: 100, currency: "USD" }, idempotencyKey: "limited-refund" }), /^Error: Payment operation exceeded resource limits$/);
    assert.deepEqual(await db.prepare("select o.status,r.status as refund_status from payment_operation o join payment_refund r on r.id=o.object_id where o.kind='refund' and o.idempotency_key=?").bind("limited-refund").first(), { status: "unknown", refund_status: "unknown" });
    await db.prepare("update payment_operation set created_at=? where object_id=?").bind(new Date(Date.now() - 30_000).toISOString(), uncertainRefund.id).run();
    refundWindow = 1_000;
    assert.equal((await uncertain.createRefund(uncertainInput)).status, "unknown");
    assert.equal(uncertainCalls, 1);
    refundWindow = stripeIdempotencyWindowMs;
    assert.equal((await uncertain.createRefund(uncertainInput)).status, "unknown");
    assert.equal(uncertainCalls, 1);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge6").first<{ refund_reserved: number }>())?.refund_reserved, 350);

    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund-reconcile-charge3", "stripe", "acct_refund", "test", "refund-checkout", "ch_789", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const unavailable = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (_key, value) => parseStripeSourceSettings(value), resolveDriver: async () => ({
      normalizeRefund: normalizeStripeRefund,
      async getAccount() { return { id: "acct_refund" }; }, async createRefund() { throw new Error("network timeout"); },
    }) });
    const oldRefund = await unavailable.createRefund({ chargeId: "refund-reconcile-charge3", amount: { amount: 200, currency: "USD" }, idempotencyKey: "old-refund" });
    assert.equal(oldRefund.status, "unknown");
    await db.prepare("update payment_operation set created_at=?,updated_at=?,retry_until=? where object_id=? and kind='refund'")
      .bind("2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", oldRefund.id).run();
    const beforeLookup = globalThis.fetch;
    let providerAmount = 201;
    let duplicateProviderRefund = false;
    let createCalls = 0;
    globalThis.fetch = async (url, options) => {
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith("/account")) return Response.json({ id: "acct_refund" });
      if (parsed.pathname.endsWith("/refunds") && options?.method === "GET") {
        assert.equal(parsed.searchParams.get("charge"), "ch_789");
        if (!parsed.searchParams.get("starting_after")) return Response.json({ has_more: true, data: [{ id: "re_other", metadata: {} }] });
        assert.equal(parsed.searchParams.get("starting_after"), "re_other");
        const match = { id: "re_found", charge: "ch_789", amount: providerAmount, currency: "usd", status: "succeeded", metadata: { refund_id: oldRefund.id } };
        return Response.json({ has_more: false, data: duplicateProviderRefund ? [match, { ...match, id: "re_duplicate" }] : [match] });
      }
      if (options?.method === "POST") createCalls += 1;
      throw new Error("Unexpected Stripe request");
    };
    try {
      const fingerprint = (await db.prepare("select fingerprint from payment_operation where object_id=? and kind='refund'").bind(oldRefund.id).first<{ fingerprint: string }>())!.fingerprint;
      await db.prepare("update payment_operation set fingerprint='{}' where object_id=? and kind='refund'").bind(oldRefund.id).run();
      await retryPaymentRefunds({ database: db, config, queue: runtime.queue });
      assert.deepEqual(await db.prepare("select error from payment_operation where object_id=? and kind='refund'").bind(oldRefund.id).first(), { error: "Payment refund reconciliation failed" });
      await db.prepare("update payment_operation set fingerprint=?,updated_at=? where object_id=? and kind='refund'").bind(fingerprint, "2020-01-01T00:00:00.000Z", oldRefund.id).run();
      await retryPaymentRefunds({ database: db, config, queue: runtime.queue });
      assert.equal((await unavailable.getRefund(oldRefund.id))?.status, "unknown");
      assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("refund-reconcile-charge3").first<{ refund_reserved: number }>())?.refund_reserved, 200);
      providerAmount = 200;
      duplicateProviderRefund = true;
      await db.prepare("update payment_operation set updated_at=? where object_id=? and kind='refund'").bind("2020-01-01T00:00:00.000Z", oldRefund.id).run();
      await retryPaymentRefunds({ database: db, config, queue: runtime.queue });
      assert.equal((await unavailable.getRefund(oldRefund.id))?.status, "unknown");
      duplicateProviderRefund = false;
      await db.prepare("update payment_operation set updated_at=? where object_id=? and kind='refund'").bind("2020-01-01T00:00:00.000Z", oldRefund.id).run();
      await retryPaymentRefunds({ database: db, config, queue: runtime.queue });
      assert.equal((await unavailable.getRefund(oldRefund.id))?.status, "succeeded");
      assert.equal((await db.prepare("select refunded_amount from payment_charge where id=?").bind("refund-reconcile-charge3").first<{ refunded_amount: number }>())?.refunded_amount, 200);
      assert.equal(createCalls, 0);
    } finally { globalThis.fetch = beforeLookup; }
  } finally { globalThis.fetch = savedFetch; await transport.close?.(); }
}
