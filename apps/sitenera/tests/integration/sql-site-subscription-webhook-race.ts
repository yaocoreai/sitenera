import { retryPaymentCancellations, reconcilePaymentSubscriptions } from "@service/common/payment/reconciliation.ts";
import { reconcileStripeSubscription } from "@service/common/payment/drivers/stripe-subscription.ts";
import { createSubscriptionService } from "@service/common/payment/subscription.ts";
import { parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { appQueues } from "@service/app/background-modules.ts";
import { defineEventSubscriber } from "@service/common/event/definition.ts";
import { getPaymentSubscriptionUpdatedEvent } from "@service/common/payment/service.ts";
import { processStripeWebhook, receiveStripeWebhook } from "@service/common/payment/webhook.ts";
import { defineBackgroundContribution, defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { defineSubscriberModule } from "@service/common/queue/module.ts";
import { defineSubscriberHandler } from "@service/common/queue/handler.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseStripeWebhookRace(db: Database, config: Config, subjectId: string) {
    await config.set("payment.driver.stripe", { visibility: "private", value: { accountId: "acct_test", mode: "test", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
    const event = getPaymentSubscriptionUpdatedEvent();
    const subscriber = defineEventSubscriber({ key: "business.subscription", event, replaySafety: "idempotent", maxAttempts: 4 });
    let delivered = 0;
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
      defineBackgroundModule("business", defineBackgroundContribution({ subscribers: [defineSubscriberModule({ definition: subscriber,
        loadHandler: async () => defineSubscriberHandler(subscriber, { required: [], create: () => async () => { delivered += 1; } }) })] })),
    ]) });
    const messages: Array<any> = [];
    const transport = { async send(message: any) { messages.push(message); }, async sendBatch(items: readonly any[]) { messages.push(...items.map((item) => item.body)); } };
    let reads = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Second subscription read did not reach the race")), 10000);
      timer.unref();
      release = () => { clearTimeout(timer); resolve(); };
    });
    const subscription = { id: "sub_test", livemode: false, metadata: { checkout_id: "subscription-webhook-race" }, status: "trialing", cancel_at_period_end: false, trial_end: 1800000000,
      items: { has_more: false, data: [{ quantity: 1, current_period_end: 1800000000, price: { id: "price_test", unit_amount: 1000, currency: "usd", billing_scheme: "per_unit", transform_quantity: null, custom_unit_amount: null, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] } };
    const reader = {
      async getAccount() { return { id: "acct_test" }; },
      async getCheckout() { return { id: "cs_test", livemode: false, mode: "subscription", status: "complete", subscription: "sub_test", currency: "usd", amount_total: 0, client_reference_id: "subscription-webhook-race", metadata: { checkout_id: "subscription-webhook-race" }, success_url: "https://site.test/success?payment_checkout=subscription-webhook-race", cancel_url: "https://site.test/cancel?payment_checkout=subscription-webhook-race" }; },
      async getSubscription() { if (++reads === 2) release(); if (reads <= 2) await barrier; return subscription; },
      async getCharge() { throw new Error("unexpected charge"); }, async getPaymentIntent() { throw new Error("unexpected payment intent"); },
      async getRefund() { throw new Error("unexpected refund"); }, async getInvoice() { throw new Error("unexpected invoice"); },
      async getInvoicePayment() { throw new Error("unexpected invoice payment"); }, async listInvoicePayments() { throw new Error("unexpected invoice payments"); },
    };
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: (id: string) => processStripeWebhook({ database: db, config, queue: runtime.queue, createReader: () => reader }, id) }; throw new Error(`Unexpected capability ${name}`); },
    } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,provider_checkout_id,return_url,cancel_url,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("subscription-webhook-race", "stripe", "acct_test", "test", "guest", subjectId, "order", "order", JSON.stringify({ kind: "recurring", amount: { amount: 1000, currency: "USD" }, description: "Trial", interval: "month", trialDays: 14 }), 1000, "USD", "open", "cs_test", "https://site.test/success", "https://site.test/cancel", 1, at, at).run();
    const send = (id: string, type: string, objectId: string) => {
      const body = new TextEncoder().encode(JSON.stringify({ id, type, livemode: false, data: { object: { id: objectId } } }));
      const signature = createHmac("sha256", "whsec_test").update("1700000000.").update(body).digest("hex");
      return receiveStripeWebhook({ database: db, config, queue: runtime.queue }, { body, signature: `t=1700000000,v1=${signature}`, now: 1700000000000 });
    };
    const before = Number((await db.prepare("select count(*) as n from event_log where event_key=?").bind(event.key).first<{n: number}>())?.n);
    const receipts = await Promise.all([send("evt_checkoutrace", "checkout.session.completed", "cs_test"), send("evt_subrace", "customer.subscription.created", "sub_test")]);
    const states = await Promise.all(receipts.map((receipt) => db.prepare("select id,status,error from payment_webhook where id=?").bind(receipt.id).first<{ id: string; status: string; error: string | null }>()));
    const failed = states.find((row) => row?.status === "retry");
    assert.ok(failed);
    assert.equal(failed.error, "Subscription changed during reconciliation");
    assert.equal(delivered, 1);
    const job = await db.prepare("select id,trace_id from queue_job_records where job_key=? and payload like ?").bind("payment.process-webhook", `%${failed.id}%`).first<{ id: string; trace_id: string }>();
    assert.ok(job);
    await db.prepare("update queue_job_records set available_at=? where id=?").bind("2020-01-01T00:00:00.000Z", job.id).run();
    const outcome = await runtime.consume({ kind: "job", delivery: "persistent", jobId: job.id, traceId: job.trace_id }, { attempt: 2 });
    assert.equal(outcome.status, "completed");
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(failed.id).first<{ status: string }>())?.status, "processed");
    assert.equal((await db.prepare("select count(*) as n from payment_subscription where checkout_id='subscription-webhook-race'").first<{ n: number }>())?.n, 1);
    assert.equal((await db.prepare("select count(*) as n from event_log where event_key=?").bind(event.key).first<{ n: number }>())?.n, before + 1);
    assert.equal(delivered, 1);
    assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("subscription-webhook-race").first<{ status: string }>())?.status, "completed");
    const deps = { database: db, queue: runtime.queue, config };
    const sub = await db.prepare("select id from payment_subscription where checkout_id=?").bind("subscription-webhook-race").first<{id: string}>();
    assert.ok(sub);
    let remote = { ...subscription };
    const cancellations = createSubscriptionService({ ...deps, retryWindowMs: () => stripeIdempotencyWindowMs,
      parseSourceSettings: (_key, value) => parseStripeSourceSettings(value), reconcileSubscription: input => reconcileStripeSubscription(deps, input),
      resolveDriver: async () => ({
        getAccount: reader.getAccount, async getSubscription() { return remote; },
        async cancelSubscription() { remote = { ...remote, status: "canceled" }; throw new Error("Local acknowledgement lost"); },
      }),
    });
    const key = "matrix-retry-cancel";
    await assert.rejects(cancellations.cancelSubscription({ subscriptionId: sub.id, when: "now", idempotencyKey: key }), /unknown/i);
    const previousFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === "/v1/account") return Response.json({ id: "acct_test" });
        if (path === "/v1/subscriptions/sub_test") return Response.json(remote);
        return new Response(null, { status: 503 });
      };
      await retryPaymentCancellations(deps, Date.now() + 11 * 60_000);
      assert.deepEqual(await db.prepare("select status,error from payment_operation where idempotency_key=?").bind(key).first(), { status: "succeeded", error: null });
      await reconcilePaymentSubscriptions(deps, Date.now() + 30 * 60_000);
      assert.equal((await db.prepare("select reconcile_error from payment_subscription where id=?").bind(sub.id).first<{reconcile_error: string | null}>())?.reconcile_error, "Subscription reconciliation failed");
    } finally { globalThis.fetch = previousFetch; }

}
