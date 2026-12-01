import assert from "node:assert/strict";
import { createCheckoutService } from "@service/common/payment/checkout.ts";
import { createRefundService } from "@service/common/payment/refund.ts";
import { createSubscriptionService, getSubscription } from "@service/common/payment/subscription.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { retryOtherDriverOperations } from "@service/common/payment/generic-recovery.ts";
import type { Payment } from "@service/common/payment/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseManualCheckout(db: Database, config: Config, subjectId: string) {
  await config.set("payment.driver.manual", { visibility: "private", value: { enabled: true } });
  let attempts = 0;
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const service = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => 60000,
    checkoutReplaySafety: () => "manual", parseCheckoutSettings: () => ({ enabled: true, accountId: "merchant", mode: "test", apiKey: "key" }),
    resolveDriver: async () => ({ async getAccount() { return { id: "merchant" }; }, async createCheckout() { attempts += 1; enter(); await blocked; throw new Error("lost response"); }, normalizeCheckout() { throw new Error("unexpected"); } }),
  });
  const input: Parameters<Payment["createCheckout"]>[0] = { driver: "manual", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "one_time", amount: { amount: 100, currency: "USD" }, description: "Order" }, idempotencyKey: "operation", returnUrl: "https://site.test/return", cancelUrl: "https://site.test/cancel" };
  const first = service.createCheckout(input);
  await entered;
  const concurrent = await service.createCheckout(input);
  assert.equal(attempts, 1);
  release();
  const unknown = await first;
  assert.equal(unknown.id, concurrent.id);
  assert.equal(unknown.status, "unknown");
  assert.equal((await service.createCheckout(input)).status, "unknown");
  assert.equal(attempts, 1);
  assert.deepEqual(await db.prepare("select status,retry_until from payment_operation where object_id=?").bind(unknown.id).first(), { status: "unknown", retry_until: null });
  await db.prepare("update payment_checkout set status='creating' where id=?").bind(unknown.id).run();
  await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", unknown.id).run();
  await retryOtherDriverOperations({ database: db, payment: { createCheckout: service.createCheckout, async createRefund() { throw new Error("unexpected"); }, async cancelSubscription() { throw new Error("unexpected"); } } });
  assert.equal((await service.getCheckout(unknown.id))?.status, "unknown");
  assert.equal(attempts, 1);

  let accountUnavailable = true;
  let recoveredAttempts = 0;
  const recoverable = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => 60000,
    checkoutReplaySafety: () => "manual", parseCheckoutSettings: () => ({ enabled: true, accountId: "merchant", mode: "test", apiKey: "key" }),
    resolveDriver: async () => ({ async getAccount() { if (accountUnavailable) throw new Error("offline"); return { id: "merchant" }; },
      async createCheckout() { recoveredAttempts += 1; return { id: "provider", url: "https://checkout.example/pay" }; },
      normalizeCheckout(result) { return { id: String(result.id), url: String(result.url) }; } }),
  });
  await assert.rejects(() => recoverable.createCheckout({ ...input, idempotencyKey: "unstarted" }), /offline/);
  assert.equal(recoveredAttempts, 0);
  const beforeClaim = await db.prepare("select o.object_id as id,o.status as operation_status,c.status as checkout_status from payment_operation o join payment_checkout c on c.id=o.object_id where o.idempotency_key=?")
    .bind("unstarted").first<{ id: string; operation_status: string; checkout_status: string }>();
  assert.equal(beforeClaim?.operation_status, "pending");
  assert.equal(beforeClaim?.checkout_status, "creating");
  await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", beforeClaim!.id).run();
  accountUnavailable = false;
  await retryOtherDriverOperations({ database: db, payment: { createCheckout: recoverable.createCheckout, async createRefund() { throw new Error("unexpected"); }, async cancelSubscription() { throw new Error("unexpected"); } } });
  assert.equal((await recoverable.getCheckout(beforeClaim!.id))?.status, "open");
  assert.equal(recoveredAttempts, 1);
}

export async function exerciseManualAdjustments(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    await config.set("payment.driver.manual", { visibility: "private", value: { enabled: true } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unknown ${name}`); },
    } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "manual", "merchant", "test", "guest", subjectId, "order", "order", "{}", 1000, "USD", "completed", 1, at, at).run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge", "manual", "merchant", "test", "checkout", "provider_charge", 1000, "USD", 0, "succeeded", 1, at, at).run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("subscription", "manual", "merchant", "test", "checkout", "provider_subscription", "{}", "active", 0, 1, at, at).run();
    const source = () => ({ accountId: "merchant", mode: "test" as const, apiKey: "key" });
    let refundCalls = 0;
    let refundEnter!: () => void;
    let refundRelease!: () => void;
    const refundEntered = new Promise<void>((resolve) => { refundEnter = resolve; });
    const refundGate = new Promise<void>((resolve) => { refundRelease = resolve; });
    const refund = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => 60000, refundReplaySafety: () => "manual", parseSourceSettings: source,
      resolveDriver: async () => ({ async getAccount() { return { id: "merchant" }; }, async createRefund(input) { assert.equal(input.currency, "USD"); refundCalls += 1; refundEnter(); await refundGate; throw new Error("lost response"); }, normalizeRefund() { throw new Error("unexpected"); } }) });
    const refundInput = { chargeId: "charge", amount: { amount: 300, currency: "USD" }, idempotencyKey: "manual-refund" };
    const firstRefund = refund.createRefund(refundInput);
    await refundEntered;
    assert.equal((await refund.createRefund(refundInput)).status, "unknown");
    refundRelease();
    const unknownRefund = await firstRefund;
    assert.equal(unknownRefund.status, "unknown");
    assert.equal((await refund.createRefund(refundInput)).status, "unknown");
    assert.equal(refundCalls, 1);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id='charge'").first<{ refund_reserved: number }>())?.refund_reserved, 300);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge_presend", "manual", "merchant", "test", "checkout", "provider_charge_presend", 1000, "USD", 0, "succeeded", 1, at, at).run();
    let refundAccountDown = true;
    let presendRefundCalls = 0;
    const presendRefund = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => 60000, refundReplaySafety: () => "manual", parseSourceSettings: source,
      resolveDriver: async () => ({ async getAccount() { if (refundAccountDown) throw new Error("offline"); return { id: "merchant" }; },
        async createRefund() { presendRefundCalls += 1; return { ok: true }; }, normalizeRefund() { return { id: "re_presend", status: "succeeded" as const }; } }) });
    await assert.rejects(() => presendRefund.createRefund({ chargeId: "charge_presend", idempotencyKey: "presend-refund" }), /offline/);
    assert.equal(presendRefundCalls, 0);
    assert.equal((await db.prepare("select status from payment_operation where idempotency_key='presend-refund'").first<{ status: string }>())?.status, "pending");
    assert.deepEqual(await db.prepare("select r.status as status,c.refund_reserved as refund_reserved from payment_refund r join payment_charge c on c.id=r.charge_id where r.id=(select object_id from payment_operation where idempotency_key='presend-refund')").first(), { status: "pending", refund_reserved: 1000 });
    refundAccountDown = false;
    assert.equal((await presendRefund.createRefund({ chargeId: "charge_presend", idempotencyKey: "presend-refund" })).status, "succeeded");
    assert.equal(presendRefundCalls, 1);
    let cancelAccountDown = true;
    let presendCancelCalls = 0;
    const presendCancel = createSubscriptionService({ database: db, config, queue: runtime.queue, retryWindowMs: () => 60000, cancellationReplaySafety: () => "manual", parseSourceSettings: source,
      async reconcileSubscription() { const value = await getSubscription(db, "subscription"); if (!value) throw new Error("missing"); return value; },
      resolveDriver: async () => ({ async getAccount() { if (cancelAccountDown) throw new Error("offline"); return { id: "merchant" }; }, async getSubscription() { return {}; }, async cancelSubscription() { presendCancelCalls += 1; throw new Error("unexpected"); } }) });
    await assert.rejects(() => presendCancel.cancelSubscription({ subscriptionId: "subscription", when: "now", idempotencyKey: "presend-cancel" }), /offline/);
    assert.equal(presendCancelCalls, 0);
    assert.equal((await db.prepare("select status from payment_operation where idempotency_key='presend-cancel'").first<{ status: string }>())?.status, "pending");

    let cancelCalls = 0;
    let cancelEnter!: () => void;
    let cancelRelease!: () => void;
    const cancelEntered = new Promise<void>((resolve) => { cancelEnter = resolve; });
    const cancelGate = new Promise<void>((resolve) => { cancelRelease = resolve; });
    const cancellation = createSubscriptionService({ database: db, config, queue: runtime.queue, retryWindowMs: () => 60000, cancellationReplaySafety: () => "manual", parseSourceSettings: source,
      async reconcileSubscription() { const value = await getSubscription(db, "subscription"); if (!value) throw new Error("missing"); return value; },
      resolveDriver: async () => ({ async getAccount() { return { id: "merchant" }; }, async getSubscription() { return {}; }, async cancelSubscription() { cancelCalls += 1; cancelEnter(); await cancelGate; throw new Error("lost response"); } }) });
    const cancelInput = { subscriptionId: "subscription", when: "now" as const, idempotencyKey: "manual-cancel" };
    const firstCancel = cancellation.cancelSubscription(cancelInput);
    await cancelEntered;
    await assert.rejects(() => cancellation.cancelSubscription(cancelInput), /unknown/i);
    cancelRelease();
    await assert.rejects(() => firstCancel, /unknown/i);
    await assert.rejects(() => cancellation.cancelSubscription(cancelInput), /unknown/i);
    assert.equal(cancelCalls, 1);
    await db.prepare("update payment_operation set updated_at=? where idempotency_key in (?,?)").bind("2020-01-01T00:00:00.000Z", "manual-refund", "manual-cancel").run();
    await retryOtherDriverOperations({ database: db, payment: { async createCheckout() { throw new Error("unexpected"); }, createRefund: refund.createRefund, cancelSubscription: cancellation.cancelSubscription } });
    assert.equal(refundCalls, 1);
    assert.equal(cancelCalls, 1);
    await db.prepare("update payment_subscription set status='canceled' where id='subscription'").run();
    await db.prepare("update payment_operation set updated_at=? where idempotency_key=?").bind("2020-01-01T00:00:00.000Z", "manual-cancel").run();
    await retryOtherDriverOperations({ database: db, payment: { async createCheckout() { throw new Error("unexpected"); }, createRefund: refund.createRefund, cancelSubscription: cancellation.cancelSubscription } });
    assert.equal((await cancellation.cancelSubscription(cancelInput)).status, "canceled");
    assert.equal((await db.prepare("select status from payment_operation where idempotency_key=?").bind("manual-cancel").first<{ status: string }>())?.status, "succeeded");
    assert.equal(cancelCalls, 1);
  } finally { await transport.close?.(); }
}
