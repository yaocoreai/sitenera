import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { reconcileStripeSubscription } from "@service/common/payment/drivers/stripe-subscription.ts";
import { parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { retryPaymentCancellations } from "@service/common/payment/reconciliation.ts";
import { CancellationOutcomeUnknownError, createSubscriptionService, recordSubscriptionObservation, SubscriptionChangedError } from "@service/common/payment/subscription.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("reconciles trial, renewal and cancellation without allowing stale provider reads to overwrite state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-subscription-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; throw new Error(`Unknown ${name}`); },
    } });
    const offer = { key: "pro", version: 1, kind: "recurring", amount: { amount: 2900, currency: "USD" }, description: "Pro", interval: "month", trialDays: 14 };
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_1", "stripe", "acct_123", "test", "member", "m_1", "membership", "m_1", JSON.stringify(offer), 2900, "USD", "open", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("update payment_checkout set return_url=?,cancel_url=? where id=?").bind("https://site.test/success", "https://site.test/cancel", "co_1").run();
    const base = { id: "sub_123", livemode: false, metadata: { checkout_id: "co_1" }, status: "trialing", cancel_at_period_end: false, trial_end: 1800000000,
      items: { data: [{ quantity: 1, current_period_end: 1800000000, price: { id: "price_1", unit_amount: 2900, currency: "usd", billing_scheme: "per_unit", transform_quantity: null, custom_unit_amount: null, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }], has_more: false } };
    const deps = { database: db, queue: runtime.queue };
    const request = { account: "acct_123", mode: "test" as const, providerSubscriptionId: "sub_123" };
    const checkoutSession = { id: "cs_1", livemode: false, mode: "subscription", subscription: "sub_123", client_reference_id: "co_1", metadata: { checkout_id: "co_1" }, currency: "usd", amount_total: 0, success_url: "https://site.test/success?payment_checkout=co_1", cancel_url: "https://site.test/cancel?payment_checkout=co_1" };
    for (const mismatch of [{ subscription: "sub_other" }, { livemode: true }, { currency: "eur" }, { client_reference_id: "co_other" }]) {
      await assert.rejects(() => reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return base; }, async listCheckoutSessionsForSubscription() { return { has_more: false, data: [{ ...checkoutSession, ...mismatch }] }; } } }), /checkout association mismatch/);
      assert.equal(await db.prepare("select id from payment_subscription where checkout_id=?").bind("co_1").first(), null);
    }
    for (const data of [[], [checkoutSession, checkoutSession]]) {
      await assert.rejects(() => reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return base; }, async listCheckoutSessionsForSubscription() { return { has_more: false, data }; } } }), /checkout is not available/);
      assert.equal(await db.prepare("select id from payment_subscription where checkout_id=?").bind("co_1").first(), null);
    }
    await assert.rejects(() => reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return base; }, async listCheckoutSessionsForSubscription() { return { has_more: false, data: [{ ...checkoutSession, cancel_url: "https://other.test/" }] }; } } }), /return URL mismatch/);
    assert.equal(await db.prepare("select id from payment_subscription where checkout_id=?").bind("co_1").first(), null);
    const trial = await reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return base; }, async listCheckoutSessionsForSubscription() { return { has_more: false, data: [checkoutSession] }; } } });
    assert.equal(trial.status, "trialing");
    assert.equal(trial.version, 1);
    assert.equal(trial.trialEnd, new Date(1800000000 * 1000).toISOString());
    await assert.rejects(() => db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("duplicate_subscription", "stripe", "acct_123", "test", "co_1", "sub_other", JSON.stringify(offer), "active", 0, 1, "2026-01-01", "2026-01-01").run());
    assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind("co_1").first(), null);
    let release!: (value: typeof base) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const older = reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { started(); return new Promise((resolve) => { release = resolve; }); } } });
    await ready;
    const active = await reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return { ...base, status: "active", cancel_at_period_end: true }; } } });
    assert.equal(active.status, "active");
    assert.equal(active.version, 2);
    assert.equal(active.cancelAtPeriodEnd, true);
    release(base);
    await assert.rejects(() => older, (error: unknown) => error instanceof SubscriptionChangedError);
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: false, accountId: "acct_123", mode: "test", apiKey: "sk_test_secret" } });
    let remote = { ...base, status: "active", cancel_at_period_end: false };
    let cancelCalls = 0;
    const service = createSubscriptionService({ ...deps, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (_key, value) => parseStripeSourceSettings(value),
      reconcileSubscription: (input) => reconcileStripeSubscription(deps, input), resolveDriver: async () => ({
      async getAccount() { return { id: "acct_123" }; },
      async getSubscription() { return remote; },
      async cancelSubscription(input) {
        cancelCalls += 1;
        if (input.when === "period_end") { remote = { ...remote, cancel_at_period_end: true }; return remote; }
        remote = { ...remote, status: "canceled", cancel_at_period_end: false };
        throw new Error("network timeout after cancellation");
      },
    }) });
    const scheduled = await service.cancelSubscription({ subscriptionId: trial.id, when: "period_end", idempotencyKey: "cancel-later" });
    assert.equal(scheduled.status, "active");
    assert.equal(scheduled.cancelAtPeriodEnd, true);
    await service.cancelSubscription({ subscriptionId: trial.id, when: "period_end", idempotencyKey: "cancel-later" });
    assert.equal(cancelCalls, 1);
    await assert.rejects(() => service.cancelSubscription({ subscriptionId: trial.id, when: "now", idempotencyKey: "cancel-later" }), /idempotency key conflict/);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_other_scope", "stripe", "acct_other", "test", "member", "m_2", "membership", "m_2", JSON.stringify(offer), 2900, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("sub_other_scope", "stripe", "acct_other", "test", "co_other_scope", "sub_other", JSON.stringify(offer), "active", 0, 1, "2026-01-01", "2026-01-01").run();
    await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: false, accountId: "acct_other", mode: "test", apiKey: "sk_test_secret" } });
    await assert.rejects(() => service.cancelSubscription({ subscriptionId: "sub_other_scope", when: "period_end", idempotencyKey: "cancel-later" }), /idempotency key conflict/);
    assert.equal(cancelCalls, 1);
    await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: false, accountId: "acct_123", mode: "test", apiKey: "sk_test_secret" } });
    await assert.rejects(() => service.cancelSubscription({ subscriptionId: trial.id, when: "now", idempotencyKey: "cancel-now" }), (error: unknown) => error instanceof CancellationOutcomeUnknownError);
    await db.prepare("update payment_operation set updated_at=? where object_id=? and kind='cancel' and idempotency_key=?")
      .bind("2020-01-01T00:00:00.000Z", trial.id, "cancel-now").run();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith("/subscriptions/sub_123") && options?.method === "GET") return Response.json(remote);
      throw new Error(`Unexpected Stripe request ${options?.method} ${path}`);
    };
    try { await retryPaymentCancellations({ ...deps, config }); }
    finally { globalThis.fetch = originalFetch; }
    const ended = await service.getSubscription(trial.id);
    assert.equal(ended?.status, "canceled");
    assert.equal((await db.prepare("select status from payment_operation where object_id=? and kind='cancel' and idempotency_key=?").bind(trial.id, "cancel-now").first<{ status: string }>())?.status, "succeeded");
    assert.equal(cancelCalls, 2);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(trial.id).first<{ count: number }>())?.count, 5);
    const bad = { ...base, items: { ...base.items, data: [{ ...base.items.data[0]!, price: { ...base.items.data[0]!.price, unit_amount: 100 } }] } };
    await assert.rejects(() => reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return bad; } } }), /price does not match/);
    const metered = { ...base, items: { ...base.items, data: [{ ...base.items.data[0]!, price: { ...base.items.data[0]!.price, recurring: { ...base.items.data[0]!.price.recurring, usage_type: "metered" } } }] } };
    await assert.rejects(() => reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return metered; } } }), /price does not match/);
    const transformed = { ...base, items: { ...base.items, data: [{ ...base.items.data[0]!, price: { ...base.items.data[0]!.price, transform_quantity: { divide_by: 100, round: "up" } } }] } };
    await assert.rejects(() => reconcileStripeSubscription(deps, { ...request, reader: { async getSubscription() { return transformed; } } }), /price does not match/);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_fake", "fake", "account_fake", "test", "member", "m_2", "membership", "m_2", JSON.stringify(offer), 2900, "USD", "open", 1, "2026-01-01", "2026-01-01").run();
    const fakeObservation = { driver: "fake", account: "account_fake", mode: "test" as const, checkoutId: "co_fake", providerSubscriptionId: "sub_123",
      expectedVersion: 0, status: "trialing" as const, cancelAtPeriodEnd: false, trialEnd: null, currentPeriodEnd: null };
    for (const invalid of [{ providerSubscriptionId: "" }, { mode: "other" }, { expectedVersion: -1 }, { expectedVersion: Number.MAX_SAFE_INTEGER },
      { status: "unexpected" }, { cancelAtPeriodEnd: "false" }, { trialEnd: "not-a-date" }, { currentPeriodEnd: "2026-01-01" }]) {
      await assert.rejects(() => recordSubscriptionObservation(deps, { ...fakeObservation, ...invalid } as typeof fakeObservation), /Invalid payment subscription observation/);
    }
    assert.equal((await db.prepare("select count(*) as count from payment_subscription where driver=?").bind("fake").first<{ count: number }>())?.count, 0);
    const fakeSubscription = await recordSubscriptionObservation(deps, fakeObservation);
    assert.notEqual(fakeSubscription.id, trial.id);
    assert.equal(fakeSubscription.status, "trialing");
    const same = await recordSubscriptionObservation(deps, { ...fakeObservation, expectedVersion: 1 });
    assert.equal(same.id, fakeSubscription.id);
    await assert.rejects(() => recordSubscriptionObservation(deps, { ...fakeObservation, expectedVersion: 1, account: "different" }), /checkout mismatch/);
    await assert.rejects(() => recordSubscriptionObservation(deps, fakeObservation), (error: unknown) => error instanceof SubscriptionChangedError);
    for (const when of ["period_end", "now"] as const) {
      await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,object_id,status,created_at,updated_at) values (?,?,?,?,'cancel',?,?,?,?, 'unknown',?,?)")
        .bind(`op_${when}`, "fake", "account_fake", "test", `key_${when}`, JSON.stringify([fakeSubscription.id, when, null]), `provider_${when}`, fakeSubscription.id, "2026-01-01", "2026-01-01").run();
    }
    const observation = { ...fakeObservation, expectedVersion: 1, status: "active" as const, cancelAtPeriodEnd: true };
    await assert.rejects(() => recordSubscriptionObservation({ ...deps, queue: { ...runtime.queue, async dispatch() { throw new Error("dispatch interrupted"); } } }, observation), /dispatch interrupted/);
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("op_period_end").first<{ status: string }>())?.status, "succeeded");
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("op_now").first<{ status: string }>())?.status, "unknown");
    const fakeActive = await recordSubscriptionObservation(deps, { ...observation, expectedVersion: 2 });
    assert.equal(fakeActive.cancelAtPeriodEnd, true);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(fakeSubscription.id).first<{ count: number }>())?.count, 2);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.publish-event' and payload like ?").bind(`%${fakeSubscription.id}%`).first<{ count: number }>())?.count, 2);
    await db.prepare("delete from payment_operation where id in (?,?)").bind("op_period_end", "op_now").run();
    await config.set("payment.driver.fake", { visibility: "private", value: { token: "fake-token" } });
    let fakeCanceled = false;
    let fakeCancelCalls = 0;
    let fakeWindow = stripeIdempotencyWindowMs;
    const fakeService = createSubscriptionService({ ...deps, config, retryWindowMs: () => fakeWindow,
      parseSourceSettings(_key, value) {
        if (value.token !== "fake-token") throw new Error("Invalid fake configuration");
        return { accountId: "account_fake", mode: "test", apiKey: "fake-token" };
      },
      async resolveDriver() { return {
        async getAccount() { return { id: "account_fake" }; }, async getSubscription() { return {}; },
        async cancelSubscription() { fakeCancelCalls += 1; fakeCanceled = true; throw new Error("response lost"); },
      }; },
      async reconcileSubscription(input) {
        assert.equal(input.driver, "fake");
        const row = await db.prepare("select version from payment_subscription where id=?").bind(fakeSubscription.id).first<{ version: number }>();
        assert.ok(row);
        return recordSubscriptionObservation(deps, { ...fakeObservation, expectedVersion: row.version,
          status: fakeCanceled ? "canceled" : "active", cancelAtPeriodEnd: !fakeCanceled });
      },
    });
    const fakeCancel = { subscriptionId: fakeSubscription.id, when: "now" as const, idempotencyKey: "fake-cancel" };
    const limitedCancel = createSubscriptionService({ ...deps, config, retryWindowMs: () => stripeIdempotencyWindowMs,
      parseSourceSettings: () => ({ accountId: "account_fake", mode: "test", apiKey: "fake-token" }),
      async resolveDriver() { return { async getAccount() { throw new Error("Too many subrequests: sensitive detail"); }, async getSubscription() { throw new Error("unexpected subscription"); }, async cancelSubscription() { throw new Error("unexpected cancellation"); } }; },
      async reconcileSubscription() { throw new Error("unexpected reconciliation"); },
    });
    await assert.rejects(() => limitedCancel.cancelSubscription({ ...fakeCancel, idempotencyKey: "limited-cancel" }), /^Error: Payment operation exceeded resource limits$/);
    assert.equal((await db.prepare("select status from payment_operation where kind='cancel' and idempotency_key=?").bind("limited-cancel").first<{ status: string }>())?.status, "unknown");
    await assert.rejects(() => fakeService.cancelSubscription(fakeCancel), (error: unknown) => error instanceof CancellationOutcomeUnknownError);
    await db.prepare("update payment_operation set created_at=? where object_id=? and kind='cancel'").bind(new Date(Date.now() - 30_000).toISOString(), fakeSubscription.id).run();
    fakeCanceled = false;
    fakeWindow = 1_000;
    await assert.rejects(() => fakeService.cancelSubscription(fakeCancel), (error: unknown) => error instanceof CancellationOutcomeUnknownError);
    assert.equal(fakeCancelCalls, 1);
    fakeWindow = stripeIdempotencyWindowMs;
    await assert.rejects(() => fakeService.cancelSubscription(fakeCancel), (error: unknown) => error instanceof CancellationOutcomeUnknownError);
    assert.equal(fakeCancelCalls, 1);
    fakeCanceled = true;
    assert.equal((await fakeService.cancelSubscription(fakeCancel)).status, "canceled");
    assert.equal(fakeCancelCalls, 1);
    await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,object_id,status,created_at,updated_at) values (?,?,?,?,'cancel',?,?,?,?, 'unknown',?,?)")
      .bind("op_confirmed_now", "fake", "account_fake", "test", "key_confirmed_now", JSON.stringify([fakeSubscription.id, "now", null]), "provider_confirmed_now", fakeSubscription.id, "2026-01-01", "2026-01-01").run();
    const finalVersion = (await fakeService.getSubscription(fakeSubscription.id))!.version;
    await recordSubscriptionObservation(deps, { ...fakeObservation, expectedVersion: finalVersion, status: "canceled", cancelAtPeriodEnd: false });
    assert.equal((await db.prepare("select status from payment_operation where id=?").bind("op_confirmed_now").first<{ status: string }>())?.status, "succeeded");
  } finally {
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
