import { recordChargeObservation } from "@service/common/payment/charge.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import "@service/app/capabilities.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { defineCapabilities } from "@service/common/capability/index.ts";
import { defineEventSubscriber } from "@service/common/event/definition.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineBackgroundContribution, defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { defineSubscriberHandler } from "@service/common/queue/handler.ts";
import { defineSubscriberModule } from "@service/common/queue/module.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { defineRouteMiddlewares, defineRouteScopeMiddlewares } from "@service/common/route/middleware.ts";
import { processStripeWebhook, receiveStripeWebhook } from "@service/common/payment/webhook.ts";
import { getPaymentChargeSucceededEvent } from "@service/common/payment/service.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseFailedPaymentDelivery(db: Database, config: Config, subjectId: string) {
  await config.set("payment.driver.stripe", { visibility: "private", value: { accountId: "acct_test", mode: "test", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
  const event = getPaymentChargeSucceededEvent();
  const subscriber = defineEventSubscriber({ key: "business.payment", event, replaySafety: "idempotent", maxAttempts: 4 });
  let available = false;
  let attempts = 0;
  let persistedBeforeCallback = false;
  const delivered: Array<{ objectId: string; version: number }> = [];
  const sent: Array<any> = [];
  const transport = { async send(message: any) { sent.push(message); }, async sendBatch(messages: readonly any[]) { sent.push(...messages.map((message) => message.body)); } };
  const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
    defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    defineBackgroundModule("business", defineBackgroundContribution({ subscribers: [defineSubscriberModule({ definition: subscriber,
      loadHandler: async () => defineSubscriberHandler(subscriber, { required: [], create: () => async (payload) => {
        attempts += 1;
        persistedBeforeCallback = (await db.prepare("select status from payment_charge where id=?").bind(payload.objectId).first<{ status: string }>())?.status === "succeeded";
        if (!available) throw new Error("Business unavailable");
        delivered.push(payload);
      } }) })] })),
  ]) });
  const reader = {
    async getAccount() { return { id: "acct_test" }; },
    async getCheckout() { return { id: "cs_testnotify", livemode: false, mode: "payment", payment_intent: "pi_testnotify", currency: "usd", amount_total: 1000, client_reference_id: "notify-checkout", metadata: { checkout_id: "notify-checkout" }, success_url: "https://site.test/success?payment_checkout=notify-checkout", cancel_url: "https://site.test/cancel?payment_checkout=notify-checkout" }; },
    async getCharge() { return { id: "ch_testnotify", livemode: false, status: "succeeded", paid: true, captured: true, amount: 1000, amount_captured: 1000, currency: "usd", payment_intent: "pi_testnotify" }; },
    async getPaymentIntent() { return { id: "pi_testnotify", livemode: false, status: "succeeded", amount: 1000, amount_received: 1000, currency: "usd", latest_charge: "ch_testnotify", metadata: { checkout_id: "notify-checkout" } }; },
    async getRefund() { throw new Error("Unexpected refund"); },
    async getSubscription() { throw new Error("Unexpected subscription"); },
    async getInvoice() { throw new Error("Unexpected invoice"); },
    async getInvoicePayment() { throw new Error("Unexpected invoice payment"); },
    async listInvoicePayments() { throw new Error("Unexpected invoice payments"); },
  };
  const background = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
    async get(name) {
      if (name === "event") return background.event;
      if (name === "payment") return { processWebhook: (id: string) => processStripeWebhook({ database: db, config, queue: background.queue, createReader: () => reader }, id) };
      throw new Error(`Unexpected capability ${name}`);
    },
  } });
  const at = new Date().toISOString();
  await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind("notify-checkout", "stripe", "acct_test", "test", "guest", subjectId, "order", "order", '{"kind":"one_time"}', 1000, "USD", "completed", 1, at, at).run();
  await db.prepare("update payment_checkout set provider_checkout_id=?,return_url=?,cancel_url=? where id=?").bind("cs_testnotify", "https://site.test/success", "https://site.test/cancel", "notify-checkout").run();
  const body = new TextEncoder().encode(JSON.stringify({ id: "evt_testnotify", type: "charge.succeeded", livemode: false, data: { object: { id: "ch_testnotify" } } }));
  const signature = createHmac("sha256", "whsec_test").update("1700000000.").update(body).digest("hex");
  const webhook = await receiveStripeWebhook({ database: db, config, queue: background.queue }, { body, signature: `t=1700000000,v1=${signature}`, now: 1700000000000 });
  const charge = await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_testnotify").first<{ id: string }>();
  assert.ok(charge);
  assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(webhook.id).first<{ status: string }>())?.status, "processed");
  assert.equal(attempts, 1, "the first business delivery runs before the webhook returns");
  assert.equal(persistedBeforeCallback, true, "the payment state is committed before the business callback");
  assert.equal((await receiveStripeWebhook({ database: db, config, queue: background.queue }, { body, signature: `t=1700000000,v1=${signature}`, now: 1700000000000 })).duplicate, true);
  assert.equal(attempts, 1, "a duplicate webhook does not repeat the initial callback");
  const delivery = sent.find((item) => item.kind === "event-delivery");
  assert.ok(delivery);
  for (let count = 2; count <= 4; count += 1) {
    await db.prepare("update event_deliveries set available_at=? where id=?").bind("2020-01-01T00:00:00.000Z", delivery.deliveryId).run();
    await background.consume(delivery, { attempt: count });
  }
  assert.deepEqual(await db.prepare("select status,attempt_count from event_deliveries where id=?").bind(delivery.deliveryId).first(), { status: "dead_letter", attempt_count: 4 });
  const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://site.test"] }, database: db, capabilities: defineCapabilities([]) });
  const app = { ...base, queue: async () => background.queue, async dispatchEventDeliveries(messages: readonly any[]) { sent.push(...messages.map((message) => message.body)); } };
  const middleware = defineRouteMiddlewares({ "test-admin": async (ctx, next) => {
    ctx.state.auth = { audience: "admin", sessionId: "session", accountId: "admin", expiresAt: "2099-01-01T00:00:00.000Z", user: { id: "admin", account: "admin", name: null, email: null, status: "active" }, variables: {} };
    return next();
  } });
  const service = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware, scopes: defineRouteScopeMiddlewares(middleware, { admin: ["test-admin"] }) }), app);
  const detail = await service.call("GET admin.event.delivery-read", { query: { deliveryId: delivery.deliveryId } });
  if (detail.result.type !== "json") throw new Error("Expected event delivery");
  const record = detail.result.data as { delivery: { id: string; status: string }; attempts: Array<{ deliveryId: string }> };
  assert.equal(record.delivery.id, delivery.deliveryId);
  assert.equal(record.delivery.status, "dead_letter");
  assert.equal(record.attempts.length, 4);
  assert.ok(record.attempts.every(item => item.deliveryId === delivery.deliveryId));
  const failed = await service.call("GET admin.payment.failed-notification-list", { query: {} });
  assert.equal(failed.result.type, "json");
  if (failed.result.type !== "json") throw new Error("Expected failed payment notifications");
  const failedItems = (failed.result.data as { items: Array<{ id: string; checkoutId: string; status: string }> }).items;
  assert.deepEqual(failedItems.filter(item => item.checkoutId === "notify-checkout").map((item) => [item.id, item.checkoutId, item.status]), [[delivery.deliveryId, "notify-checkout", "dead_letter"]]);
  const list = await service.call("GET admin.payment.notification-list", { query: { checkoutId: "notify-checkout" } });
  assert.equal(list.result.type, "json");
  if (list.result.type !== "json") throw new Error("Expected notification list");
  const items = (list.result.data as { items: Array<{ event: { deliveries: Array<{ id: string; status: string; attemptCount: number }> } }> }).items;
  assert.deepEqual(items[0]?.event.deliveries.map((item) => [item.id, item.status, item.attemptCount]), [[delivery.deliveryId, "dead_letter", 4]]);
  for (let version = 2; version <= 22; version += 1) {
    await db.prepare("insert into payment_transition (id,object_id,version,event_key,created_at) values (?,?,?,?,?)")
      .bind(`newer-${version}`, charge.id, version, "payment.charge.succeeded", "2099-01-01T00:00:00.000Z").run();
  }
  const laterPage = await service.call("GET admin.payment.notification-list", { query: { checkoutId: "notify-checkout" } });
  if (laterPage.result.type !== "json") throw new Error("Expected notification list");
  assert.ok(!(laterPage.result.data as { items: Array<{ version: number }> }).items.some((item) => item.version === 1));
  const focused = await service.call("GET admin.payment.notification-list", { query: { checkoutId: "notify-checkout", deliveryId: delivery.deliveryId } });
  if (focused.result.type !== "json") throw new Error("Expected focused notification");
  assert.deepEqual((focused.result.data as { items: Array<{ version: number; event: { deliveries: Array<{ id: string }> } }> }).items.map((item) => [item.version, item.event.deliveries[0]?.id]), [[1, delivery.deliveryId]]);
  await assert.rejects(() => service.call("GET admin.payment.notification-list", { query: { checkoutId: "notify-checkout", deliveryId: "missing" } }), /notification not found/i);
  await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind("other-checkout", "stripe", "acct_test", "test", "member", "other", "order", "other", '{"kind":"one_time"}', 1000, "USD", "completed", 1, at, at).run();
  await assert.rejects(() => service.call("GET admin.payment.notification-list", { query: { checkoutId: "other-checkout", deliveryId: delivery.deliveryId } }), /notification not found/i);
  await assert.rejects(() => service.call("POST admin.payment.notification-retry", { body: { checkoutId: "other", deliveryId: delivery.deliveryId } }), /notification not found/i);
  available = true;
  const result = await service.call("POST admin.payment.notification-retry", { body: { checkoutId: "notify-checkout", deliveryId: delivery.deliveryId } });
  assert.equal(result.result.type, "json");
  if (result.result.type === "json") assert.equal((result.result.data as { replayed: number }).replayed, 1);
  const redelivery = sent.filter((item) => item.kind === "event-delivery").at(-1);
  assert.equal(redelivery.deliveryId, delivery.deliveryId);
  assert.equal((await background.consume(redelivery, { attempt: 1 })).status, "completed");
  const recovered = await service.call("GET admin.payment.failed-notification-list", { query: {} });
  if (recovered.result.type !== "json") throw new Error("Expected failed payment notifications");
  assert.deepEqual((recovered.result.data as { items: Array<{ checkoutId: string }> }).items.filter(item => item.checkoutId === "notify-checkout"), []);
  assert.equal(attempts, 5);
  assert.deepEqual(delivered.map((item) => [item.objectId, item.version]), [[charge.id, 1]]);
  assert.deepEqual(await db.prepare("select status from event_deliveries where id=?").bind(delivery.deliveryId).first(), { status: "completed" });
  assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_testnotify").first<{ count: number }>())?.count, 1);
  const publication = await db.prepare("select publication_job_id from payment_transition where object_id=? and version=1").bind(charge.id).first<{ publication_job_id: string }>();
  assert.ok(publication);
  const jobId = publication.publication_job_id;
  await db.prepare("update queue_job_records set status='dead_letter' where id=?").bind(jobId).run();
  const publications = await service.call("GET admin.payment.failed-publication-list", { query: {} });
  assert.ok(publications.result.type === "json");
  assert.ok((publications.result.data as { items: { id: string; checkoutId: string }[] }).items
    .some(row => row.id === jobId && row.checkoutId === "notify-checkout"));
  await assert.rejects(service.call("POST admin.payment.publication-retry", { body: { checkoutId: "other-checkout", jobId } }), /not found/i);
  const retried = await service.call("POST admin.payment.publication-retry", { body: { checkoutId: "notify-checkout", jobId } });
  assert.ok(retried.result.type === "json");
  assert.equal((retried.result.data as { replayed: number }).replayed, 1);
  const pendingId = crypto.randomUUID();
  const observed = { driver: "stripe", account: "acct_test", mode: "test" as const, checkoutId: "notify-checkout",
    providerChargeId: "ch_matrix_pending", amount: { currency: "USD", amount: 1000 }, status: "succeeded" as const };
  await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,0,?,?,?,?)")
    .bind(pendingId, observed.driver, observed.account, observed.mode, observed.checkoutId, observed.providerChargeId, 1000, "USD", "pending", 1, at, at).run();
  const observe = () => recordChargeObservation({ database: db, queue: background.queue }, observed);
  const concurrent = await Promise.all([observe(), observe()]);
  assert.equal(concurrent.filter(result => result.changed).length, 1);
  assert.ok(concurrent.every(result => result.id === pendingId));
  await assert.rejects(recordChargeObservation({ database: db, queue: background.queue }, { ...observed, status: "failed" }), /conflicting terminal/);
  assert.deepEqual(await db.prepare("select status,version from payment_charge where id=?").bind(pendingId).first(), { status: "succeeded", version: 2 });
  assert.deepEqual(await db.prepare("select count(*) as n from payment_transition where object_id=?").bind(pendingId).first(), { n: 1 });
}
