import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import assert from "node:assert/strict";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { createRefundService, recordRefundObservation } from "@service/common/payment/refund.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseConcurrentRefund(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    await config.set("payment.driver.fake", { visibility: "private", value: { token: "fake" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unknown ${name}`); } } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("matrix-async-checkout", "fake", "account", "test", "guest", subjectId, "order", "order", "{}", 500, "USD", "completed", 1, at, at).run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("matrix-async-charge", "fake", "account", "test", "matrix-async-checkout", "transaction", 500, "USD", 0, "succeeded", 1, at, at).run();
    let calls = 0;
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const service = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs, refundReplaySafety: () => "manual", singleRefundPerCharge: () => true,
      parseSourceSettings: () => ({ accountId: "account", mode: "test", apiKey: "fake" }), resolveDriver: async () => ({
        async getAccount() { return { id: "account" }; },
        async createRefund() { calls += 1; entered(); await wait; return {}; },
        normalizeRefund() { return { id: null, status: "pending" }; },
      }) });
    const input = { chargeId: "matrix-async-charge", amount: { amount: 200, currency: "USD" }, idempotencyKey: "refund" };
    const first = service.createRefund(input);
    await started;
    const concurrent = await service.createRefund(input);
    assert.equal(concurrent.status, "unknown");
    await assert.rejects(() => service.createRefund({ chargeId: "matrix-async-charge", amount: { amount: 100, currency: "USD" }, idempotencyKey: "other" }), /only one refund/);
    release();
    const accepted = await first;
    assert.equal(accepted.status, "pending");
    assert.equal((await service.createRefund(input)).status, "pending");
    assert.equal(calls, 1);
    await recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: accepted.id, providerRefundId: null, status: "succeeded" });
    assert.equal((await service.getRefund(accepted.id))?.status, "succeeded");
    await recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: accepted.id, providerRefundId: "ref_later", status: "succeeded" });
    await recordRefundObservation({ database: db, queue: runtime.queue }, { refundId: accepted.id, providerRefundId: "ref_later", status: "succeeded" });
    assert.equal((await db.prepare("select provider_refund_id from payment_refund where id=?").bind(accepted.id).first<{ provider_refund_id: string }>())?.provider_refund_id, "ref_later");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id='matrix-async-charge'").first(), { refunded_amount: 200, refund_reserved: 0 });
    await assert.rejects(() => service.createRefund({ chargeId: "matrix-async-charge", amount: { amount: 100, currency: "USD" }, idempotencyKey: "after-success" }), /only one refund/);
    assert.equal((await service.createRefund(input)).id, accepted.id);
    assert.equal(calls, 1);
    return { providerCalls: calls, status: accepted.status, refunded: 200 };
  } finally {
    await transport.close?.();
  }
}

export async function exerciseLargeRefund(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    await config.set("payment.driver.fake", { visibility: "private", value: { token: "fake" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unknown ${name}`); },
    } });
    const total = Number.MAX_SAFE_INTEGER;
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_large", "fake", "account", "test", "guest", subjectId, "order", "o", "{}", total, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge_large", "fake", "account", "test", "co_large", "provider_charge", total, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const amounts: number[] = [];
    const service = createRefundService({ database: db, config, queue: runtime.queue, retryWindowMs: () => stripeIdempotencyWindowMs,
      parseSourceSettings: () => ({ accountId: "account", mode: "test", apiKey: "fake" }), resolveDriver: async () => ({
        async getAccount() { return { id: "account" }; },
        async createRefund(input) { amounts.push(input.amount); return { id: `provider_${input.refundId}` }; },
        normalizeRefund(response) { return { id: String(response.id), status: "succeeded" }; },
      }) });
    const partial = 3_000_000_000;
    assert.equal((await service.createRefund({ chargeId: "charge_large", amount: { amount: partial, currency: "USD" }, idempotencyKey: "partial" })).status, "succeeded");
    assert.equal((await service.createRefund({ chargeId: "charge_large", idempotencyKey: "remaining" })).amount.amount, total - partial);
    assert.deepEqual(amounts, [partial, total - partial]);
    assert.deepEqual(await db.prepare("select amount,refunded_amount,refund_reserved from payment_charge where id=?").bind("charge_large").first(),
      { amount: total, refunded_amount: total, refund_reserved: 0 });
    await assert.rejects(() => db.prepare("update payment_charge set amount=? where id=?").bind("9007199254740992", "charge_large").run());
  } finally {
    await transport.close?.();
  }
}
