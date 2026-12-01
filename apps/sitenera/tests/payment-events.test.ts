import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { DatabaseStatement } from "@platform/capability/contracts.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { paymentPublishEventJob } from "@service/common/payment/events.ts";
import { recordChargeObservation } from "@service/common/payment/charge.ts";
import { createRefundService } from "@service/common/payment/refund.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { normalizeStripeRefund } from "@service/common/payment/drivers/stripe.ts";
import { parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { reconcilePaymentSubscriptions, reconcilePendingCheckouts, reconcilePendingRefunds, retryPaymentCancellations, retryPaymentCheckouts, retryPaymentRefunds, retryPaymentWebhooks } from "@service/common/payment/reconciliation.ts";
import { getPaymentChargeFailedEvent, getPaymentChargeSucceededEvent, getPaymentRefundUpdatedEvent, getPaymentSubscriptionUpdatedEvent } from "@service/common/payment/service.ts";
import { background as paymentBackground } from "@service/common/payment/background.ts";
import { defineEventSubscriber } from "@service/common/event/definition.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

function withStringVersion(statement: DatabaseStatement): DatabaseStatement {
  return {
    bind(...values) { return withStringVersion(statement.bind(...values)); },
    async first<T>() {
      const row = await statement.first<T>();
      if (!row || typeof row !== "object" || !("version" in row)) return row;
      return { ...row, version: String(row.version) } as T;
    },
    all: <T>() => statement.all<T>(),
    run: () => statement.run(),
  };
}

it("exposes each registered payment event for feature subscriptions", () => {
  const events = [getPaymentChargeSucceededEvent(), getPaymentChargeFailedEvent(), getPaymentRefundUpdatedEvent(), getPaymentSubscriptionUpdatedEvent()];
  assert.deepEqual(events.map((event) => event.key), ["payment.charge.succeeded", "payment.charge.failed", "payment.refund.updated", "payment.subscription.updated"]);
  for (const [index, event] of events.entries()) {
    assert.ok(paymentBackground.events?.includes(event));
    const subscriber = defineEventSubscriber({ key: `consumer.payment.event${index}`, event, queueKey: "default", maxAttempts: 2, replaySafety: "idempotent" });
    assert.equal(subscriber.event.key, event.key);
  }
});

it("keeps other drivers outside Stripe reconciliation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-driver-reconcile-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); },
    } });
    const time = "2020-01-01T00:00:00.000Z";
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,provider_checkout_id,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_fake", "fake", "account", "test", "member", "m", "order", "o", "{}", 1000, "USD", "unknown", "provider_co", 1, time, time).run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge_fake", "fake", "account", "test", "co_fake", "provider_charge", 1000, "USD", 0, "succeeded", 1, time, time).run();
    await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,provider_refund_id,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("refund_fake", "fake", "account", "test", "charge_fake", "provider_refund", 100, "USD", "pending", 1, time, time).run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("subscription_fake", "fake", "account", "test", "co_fake", "provider_sub", "{}", "active", 0, 1, time, time).run();
    for (const [kind, objectId] of [["checkout", "co_fake"], ["refund", "refund_fake"], ["cancel", "subscription_fake"]]) {
      await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,retry_until,object_id,status,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(`op_${kind}`, "fake", "account", "test", kind, `key_${kind}`, "[]", `provider_${kind}`, "2099-01-01T00:00:00.000Z", objectId, "unknown", time, time).run();
    }
    await db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)")
      .bind("webhook_fake", "fake", "account", "test", "event", "test", "received", "{}", time, time).run();
    const deps = { database: db, config, queue: runtime.queue };
    const retriedWebhooks: string[] = [];
    const retryAt = Date.now();
    await retryPaymentWebhooks({ ...deps, payment: { async processWebhook(id) { retriedWebhooks.push(id); } } }, retryAt);
    assert.deepEqual(retriedWebhooks, ["webhook_fake"]);
    await retryPaymentCheckouts(deps);
    await reconcilePendingCheckouts(deps);
    await retryPaymentRefunds(deps);
    await reconcilePendingRefunds(deps);
    await retryPaymentCancellations(deps);
    await reconcilePaymentSubscriptions(deps);
    const operations = await db.prepare("select status,error,updated_at,retry_until from payment_operation where driver='fake' order by kind").all<{ status: string; error: string | null; updated_at: string; retry_until: string }>();
    assert.equal(operations.results.length, 3);
    for (const operation of operations.results) assert.deepEqual(operation, { status: "unknown", error: null, updated_at: time, retry_until: "2099-01-01T00:00:00.000Z" });
    assert.deepEqual(await db.prepare("select status,updated_at from payment_webhook where id='webhook_fake'").first(), { status: "received", updated_at: new Date(retryAt).toISOString() });
    assert.deepEqual(await db.prepare("select updated_at,reconcile_at,reconcile_error from payment_subscription where id='subscription_fake'").first(), { updated_at: time, reconcile_at: null, reconcile_error: null });
    assert.equal((await db.prepare("select updated_at from payment_refund where id='refund_fake'").first<{ updated_at: string }>())?.updated_at, time);
    assert.equal((await db.prepare("select updated_at from payment_checkout where id='co_fake'").first<{ updated_at: string }>())?.updated_at, time);
  } finally {
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("atomically records payment work and publishes an idempotent persistent event", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-events-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); },
    } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "stripe", "acct_1", "test", "member", "m1", "order", "o1", "{}", 1000, "USD", "open", 1, "2026-01-01", "2026-01-01").run();
    const observation = { driver: "stripe", account: "acct_1", mode: "test" as const, checkoutId: "checkout", providerChargeId: "ch_1", amount: { amount: 1000, currency: "USD" }, status: "succeeded" as const };
    const [first, duplicate] = await Promise.all([
      recordChargeObservation({ database: db, queue: runtime.queue }, observation),
      recordChargeObservation({ database: db, queue: runtime.queue }, observation),
    ]);
    assert.equal(first.id, duplicate.id);
    assert.deepEqual([first.changed, duplicate.changed].sort(), [false, true]);
    const countChanges = await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(first.id).first<{ count: number }>();
    assert.equal(countChanges?.count, 1);
    const chargeJob = await db.prepare("select id,trace_id from queue_job_records where job_key=?").bind("payment.publish-event").first<{ id: string; trace_id: string }>();
    assert.ok(chargeJob);
    assert.equal((await runtime.queue.consume({ kind: "job", delivery: "persistent", jobId: chargeJob.id, traceId: chargeJob.trace_id }, { attempt: 1 })).status, "completed");
    await assert.rejects(() => recordChargeObservation({ database: db, queue: runtime.queue }, { ...observation, providerChargeId: "ch_bad", amount: { amount: 999, currency: "USD" } }), /does not match/);
    await assert.rejects(() => recordChargeObservation({ database: db, queue: runtime.queue }, { ...observation, providerChargeId: "ch_bad", amount: { amount: 999, currency: "USD" }, verifiedSubscriptionId: "sub_unrelated" }), /does not match subscription/);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("pending", "stripe", "acct_1", "test", "checkout", "ch_pending", 1000, "USD", 0, "pending", 3_000_000_000, "2026-01-01", "2026-01-01").run();
    const stringVersionDatabase = { ...db, prepare(query: string) {
      const statement = db.prepare(query);
      return query.startsWith("select id,checkout_id,amount,currency,status,version from payment_charge where") ? withStringVersion(statement) : statement;
    } };
    const pendingObservation = { ...observation, providerChargeId: "ch_pending" };
    const results = await Promise.allSettled([
      recordChargeObservation({ database: stringVersionDatabase, queue: runtime.queue }, pendingObservation),
      recordChargeObservation({ database: stringVersionDatabase, queue: runtime.queue }, { ...pendingObservation, status: "failed" }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const pendingTransitions = await db.prepare("select count(*) as count from payment_transition where object_id=?").bind("pending").first<{ count: number }>();
    assert.equal(pendingTransitions?.count, 1);
    assert.equal((await db.prepare("select version from payment_transition where object_id=?").bind("pending").first<{ version: number }>())?.version, 3_000_000_001);
    const payload = { event: "payment.charge.succeeded" as const, data: { objectId: "charge_1", version: 2, subject: { kind: "member", id: "m1" }, reference: { kind: "order", id: "o1" } } };
    const plan = await runtime.queue.prepare({ job: paymentPublishEventJob, payload });
    await db.batch([
      db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)")
        .bind("inbox", "stripe", "acct_1", "test", "evt_1", "charge.succeeded", "processed", "{}", "2026-01-01", "2026-01-01"),
      ...plan.statements,
    ]);
    const outcome = await runtime.queue.consume({ kind: "job", delivery: "persistent", jobId: plan.receipt.jobId, traceId: plan.wakeup.traceId }, { attempt: 1 });
    assert.equal(outcome.status, "completed");
    const second = await runtime.queue.prepare({ job: paymentPublishEventJob, payload });
    await db.batch(second.statements);
    assert.equal((await runtime.queue.consume({ kind: "job", delivery: "persistent", jobId: second.receipt.jobId, traceId: second.wakeup.traceId }, { attempt: 1 })).status, "completed");
    const count = await db.prepare("select count(*) as count from event_log where event_key=? and dedupe_key=?").bind("payment.charge.succeeded", "charge_1:2").first<{ count: number }>();
    assert.equal(count?.count, 1);
    const rollback = await runtime.queue.prepare({ job: paymentPublishEventJob, payload: { ...payload, data: { ...payload.data, version: 3 } } });
    await assert.rejects(() => db.batch([
      db.prepare("insert into payment_webhook (id) values (?)").bind("invalid"),
      ...rollback.statements,
    ]));
    assert.equal(await db.prepare("select id from queue_job_records where id=?").bind(rollback.receipt.jobId).first(), null);
  } finally {
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("recovers a committed payment event when dispatch is interrupted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-event-recovery-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); },
    } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "stripe", "acct_1", "test", "member", "m1", "order", "o1", "{}", 1000, "USD", "open", 1, "2026-01-01", "2026-01-01").run();
    const observation = { driver: "stripe", account: "acct_1", mode: "test" as const, checkoutId: "checkout", providerChargeId: "ch_recovery", amount: { amount: 1000, currency: "USD" }, status: "succeeded" as const };
    const interrupted = { ...runtime.queue, async consume() { throw new Error("process stopped before dispatch"); }, async dispatch() { throw new Error("process stopped before dispatch"); } };
    await assert.rejects(() => recordChargeObservation({ database: db, queue: interrupted }, observation), /before dispatch/);
    const charge = await db.prepare("select id,status from payment_charge where provider_charge_id=?").bind("ch_recovery").first<{ id: string; status: string }>();
    assert.equal(charge?.status, "succeeded");
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key=? and status='recorded'").bind("payment.publish-event").first<{ count: number }>())?.count, 1);
    const cycle = await runtime.schedule.runDue({ skipSchedules: true });
    assert.equal(cycle.queueDispatched, 1);
    await runtime.startConsumers();
    await transport.flush();
    const eventKey = `${charge!.id}:1`;
    assert.equal((await db.prepare("select count(*) as count from event_log where event_key=? and dedupe_key=?").bind("payment.charge.succeeded", eventKey).first<{ count: number }>())?.count, 1);
    assert.equal((await recordChargeObservation({ database: db, queue: runtime.queue }, observation)).changed, false);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(charge!.id).first<{ count: number }>())?.count, 1);
  } finally {
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("recovers a refund intent and its initial event after dispatch is interrupted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-refund-event-recovery-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await config.set("payment.driver.stripe", { visibility: "private", value: { accountId: "acct_1", mode: "test", apiKey: "sk_test_secret" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); },
    } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "stripe", "acct_1", "test", "member", "m1", "order", "o1", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge", "stripe", "acct_1", "test", "checkout", "ch_1", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    let providerCalls = 0;
    const dependencies = { database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (_key: string, value: Readonly<Record<string, unknown>>) => parseStripeSourceSettings(value), resolveDriver: async () => ({
      normalizeRefund: normalizeStripeRefund,
      async getAccount() { return { id: "acct_1" }; },
      async createRefund(input: { chargeId: string; amount: number; refundId: string }) {
        providerCalls += 1;
        return { id: `re_${input.refundId}`, charge: input.chargeId, amount: input.amount, currency: "usd", status: "succeeded" };
      },
    }) };
    const input = { chargeId: "charge", amount: { amount: 400, currency: "USD" }, idempotencyKey: "refund-retry" };
    const interrupted = createRefundService({ ...dependencies, queue: { ...runtime.queue, async consume() { throw new Error("dispatch interrupted"); }, async dispatch() { throw new Error("dispatch interrupted"); } } });
    await assert.rejects(() => interrupted.createRefund(input), /dispatch interrupted/);
    const intent = await db.prepare("select id,status,version from payment_refund where charge_id=?").bind("charge").first<{ id: string; status: string; version: number }>();
    assert.ok(intent);
    assert.equal(intent.status, "pending");
    assert.equal(intent.version, 1);
    assert.equal(providerCalls, 0);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("charge").first<{ refund_reserved: number }>())?.refund_reserved, 400);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event' and status='recorded'").first<{ count: number }>())?.count, 1);
    assert.equal((await runtime.schedule.runDue({ skipSchedules: true })).queueDispatched, 1);
    await runtime.startConsumers();
    await transport.flush();
    assert.equal((await db.prepare("select count(*) as count from event_log where event_key=? and dedupe_key=?").bind("payment.refund.updated", `${intent.id}:1`).first<{ count: number }>())?.count, 1);
    const service = createRefundService({ ...dependencies, queue: runtime.queue });
    const recovered = await service.createRefund(input);
    assert.equal(recovered.id, intent.id);
    assert.equal(recovered.status, "succeeded");
    assert.equal((await service.createRefund(input)).id, intent.id);
    assert.equal(providerCalls, 1);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("charge").first(), { refunded_amount: 400, refund_reserved: 0 });
    let dispatchCount = 0;
    const interruptedAfterConfirmation = createRefundService({ ...dependencies, queue: { ...runtime.queue, async consume(envelope, delivery) {
      if (dispatchCount === 1) throw new Error("dispatch interrupted after confirmation");
      return runtime.queue.consume(envelope, delivery);
    }, async dispatch(job) {
      dispatchCount += 1;
      if (dispatchCount === 2) throw new Error("dispatch interrupted after confirmation");
      return runtime.queue.dispatch(job);
    } } });
    const confirmed = await interruptedAfterConfirmation.createRefund({ chargeId: "charge", amount: { amount: 200, currency: "USD" }, idempotencyKey: "confirmed-before-dispatch" });
    assert.equal(confirmed.status, "succeeded");
    assert.deepEqual(await db.prepare("select status,error from payment_operation where object_id=? and kind='refund'").bind(confirmed.id).first(), { status: "succeeded", error: null });
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind("charge").first(), { refunded_amount: 600, refund_reserved: 0 });
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event' and status='recorded' and payload like ?").bind(`%${confirmed.id}%`).first<{ count: number }>())?.count, 1);
    await runtime.schedule.runDue({ skipSchedules: true });
    await transport.flush();
    assert.equal((await db.prepare("select count(*) as count from event_log where event_key=? and dedupe_key=?").bind("payment.refund.updated", `${confirmed.id}:${confirmed.version}`).first<{ count: number }>())?.count, 1);
  } finally {
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

for (const subscriberAttempts of [1, 100]) it(`limits business delivery to one attempt and three retries with subscriber limit ${subscriberAttempts}`, async () => {
  const { defineBackground } = await import("@service/common/queue/definitions.ts");
  const { defineSubscriberModule } = await import("@service/common/queue/module.ts");
  const { defineSubscriberHandler } = await import("@service/common/queue/handler.ts");
  const { defineEvents } = await import("@service/common/event/registry.ts");
  const dir = await mkdtemp(join(tmpdir(), "payment-event-retries-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const event = getPaymentChargeSucceededEvent();
    const subscriber = defineEventSubscriber({ key: "business.payment", event, maxAttempts: subscriberAttempts, replaySafety: "idempotent" });
    const sent: Array<unknown> = [];
    const runtime = createBackgroundRuntime({ database: db, transport: { async send() {}, async sendBatch(messages) { sent.push(...messages.map((message) => message.body)); } },
      catalog: createStaticBackgroundCatalog(defineBackground({ queues: appQueues, jobs: [], events: defineEvents([event]), subscribers: [defineSubscriberModule({ definition: subscriber, loadHandler: async () => defineSubscriberHandler(subscriber, { required: [], create: () => async () => { throw new Error("Business unavailable"); } }) })], schedules: [] })),
      capabilities: { async get(name) { throw new Error(`Unexpected capability ${name}`); } } });
    const published = await runtime.event.publish({ event, payload: { objectId: "charge", version: 1, subject: { kind: "member", id: "m" }, reference: { kind: "order", id: "o" } }, dedupeKey: "charge:1" });
    assert.equal(published.deliveries, 1);
    const delivery = await db.prepare("select id,retry_limit from event_deliveries where event_id=?").bind(published.eventId).first<{ id: string; retry_limit: number }>();
    assert.equal(delivery?.retry_limit, 4);
    const envelope = sent[0] as { kind: "event-delivery"; delivery: "persistent"; deliveryId: string; traceId: string };
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await db.prepare("update event_deliveries set available_at=? where id=?").bind("2020-01-01T00:00:00.000Z", delivery!.id).run();
      const outcome = await runtime.consume(envelope, { attempt });
      assert.equal(outcome.status, attempt < 4 ? "retry" : "completed");
    }
    const result = await db.prepare("select status,attempt_count from event_deliveries where id=?").bind(delivery!.id).first<{ status: string; attempt_count: number }>();
    assert.deepEqual(result, { status: "dead_letter", attempt_count: 4 });
  } finally { db.close(); await rm(dir, { recursive: true, force: true }); }
});

it("exhausts payment publication after its inline attempt and three retries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "payment-publication-retries-"));
  const database = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    let attempts = 0;
    const runtime = createBackgroundRuntime({ database, transport: { async send() {}, async sendBatch() {} }, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) {
        if (name === "event") return { async publish() { attempts += 1; throw new Error("Event store unavailable"); } };
        throw new Error(`Unexpected capability ${name}`);
      },
    } });
    const plan = await runtime.queue.prepare({ job: paymentPublishEventJob, payload: { event: "payment.charge.succeeded", data: { objectId: "charge", version: 1, subject: { kind: "member", id: "member" }, reference: { kind: "order", id: "order" } } } });
    await database.batch(plan.statements);
    const envelope = { kind: "job" as const, delivery: "persistent" as const, jobId: plan.receipt.jobId, traceId: plan.wakeup.traceId };
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await database.prepare("update queue_job_records set available_at=? where id=?").bind("2020-01-01T00:00:00.000Z", plan.receipt.jobId).run();
      await runtime.queue.consume(envelope, { attempt });
    }
    assert.deepEqual(await database.prepare("select status,retry_limit,attempt_count from queue_job_records where id=?").bind(plan.receipt.jobId).first(), { status: "dead_letter", retry_limit: 4, attempt_count: 4 });
    await runtime.queue.consume(envelope, { attempt: 5 });
    assert.equal(attempts, 4);
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});
