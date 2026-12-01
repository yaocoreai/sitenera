import { reconcileCreemPayments } from "@service/common/payment/drivers/creem-notifications.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { appPayment } from "@service/app/payment.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { createPaymentService } from "@service/common/payment/service.ts";
import type { Payment } from "@service/common/payment/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function creemWorkflow(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.creem", { visibility: "private", value: { enabled: true, mode: "test", accountId: "sto_123", apiKey: "secret", webhookId: "wh_123", webhookSecret: "signing-secret", taxCategory: "saas" } });
    let checkoutId = "";
    let successUrl = "";
    let paid = false;
    let refunded = false;
    let refunds = 0;
    const product = { id: "prod_123", mode: "test", price: 1200, currency: "USD", billing_type: "onetime", tax_mode: "inclusive", tax_category: "saas" };
    globalThis.fetch = async (request, init) => {
      const url = new URL(String(request));
      assert.equal(url.origin, "https://test-api.creem.io");
      if (url.pathname === "/v1/webhooks/wh_123") return Response.json({ id: "wh_123", mode: "test", store_id: "sto_123" });
      if (url.pathname === "/v1/products") return Response.json(product);
      if (url.pathname === "/v1/products/prod_123") return Response.json(product);
      if (url.pathname === "/v1/checkouts") {
        if (init?.method === "POST") { const body = JSON.parse(String(init.body)); checkoutId = body.request_id; successUrl = body.success_url; }
        return Response.json({ id: "ch_123", mode: "test", status: paid ? "completed" : "pending", request_id: checkoutId, product: "prod_123", success_url: successUrl,
          checkout_url: "https://checkout.creem.io/pay/ch_123", ...(paid ? { order: { id: "ord_123", transaction: "tran_123" } } : {}) });
      }
      if (url.pathname === "/v1/transactions") return Response.json({ id: "tran_123", mode: "test", status: refunded ? "refunded" : "paid", order: "ord_123", amount_paid: 1200, refunded_amount: refunded ? 1200 : null, currency: "USD" });
      if (url.pathname === "/v1/refunds") { refunds += 1; return Response.json({ status: "pending" }); }
      throw new Error("Unexpected Creem request");
    };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); } } });
    const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app: base, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), { ...base, async payment() { return payment; } }));
    const checkout = await payment.createCheckout({ driver: "creem", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "one_time", amount: { amount: 1200, currency: "USD" }, description: "Product" }, idempotencyKey: "creem-one", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" });
    assert.equal(checkout.status, "open");
    const notify = (event: object) => {
      const body = JSON.stringify(event);
      const signature = createHmac("sha256", "signing-secret").update(body).digest("hex");
      return gateway(new Request("http://service.test/_/public/payment/webhook?driver=creem", { method: "POST", headers: { "content-type": "application/json", "creem-signature": signature }, body }));
    };
    paid = true;
    const event = { id: "evt_123", eventType: "checkout.completed", object: { id: "ch_123", mode: "test", request_id: checkout.id } };
    assert.equal((await notify(event)).status, 200);
    assert.equal((await payment.getCheckout(checkout.id))?.status, "completed");
    assert.equal((await notify(event)).status, 200);
    const charge = await db.prepare("select id from payment_charge where checkout_id=?").bind(checkout.id).first<{ id: string }>();
    assert.ok(charge);
    await assert.rejects(() => payment.createRefund({ chargeId: charge.id, amount: { amount: 100, currency: "USD" }, idempotencyKey: "creem-partial" }), /unsupported/i);
    const request = { chargeId: charge.id, idempotencyKey: "creem-full" };
    const refund = await payment.createRefund(request);
    assert.equal(refund.status, "pending");
    assert.equal((await payment.createRefund(request)).status, "pending");
    assert.equal(refunds, 1);
    refunded = true;
    assert.equal((await notify({ id: "evt_refund", eventType: "refund.created", object: { id: "ref_123", mode: "test", status: "succeeded", refund_amount: 1200, refund_currency: "USD", transaction: { id: "tran_123" } } })).status, 200);
    assert.equal((await payment.getRefund(refund.id))?.status, "succeeded");
    assert.equal((await db.prepare("select provider_refund_id from payment_refund where id=?").bind(refund.id).first<{ provider_refund_id: string }>())?.provider_refund_id, "ref_123");
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); }
}

export async function creemWorkflowTrial(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.creem", { visibility: "private", value: { enabled: true, mode: "test", accountId: "sto_123", apiKey: "secret", webhookId: "wh_123", webhookSecret: "signing-secret", taxCategory: "saas" } });
    let checkoutId = "";
    let successUrl = "";
    let completed = false;
    let subscriptionStatus = "trialing";
    let transactionAvailable = false;
    let cancellations = 0;
    const product = { id: "prod_123", mode: "test", price: 1200, currency: "USD", billing_type: "recurring", billing_period: "every-month", trial_period_days: 7, trial_price: null, tax_mode: "inclusive", tax_category: "saas" };
    globalThis.fetch = async (request, init) => {
      const url = new URL(String(request));
      if (url.pathname === "/v1/webhooks/wh_123") return Response.json({ id: "wh_123", mode: "test", store_id: "sto_123" });
      if (url.pathname === "/v1/products" || url.pathname === "/v1/products/prod_123") return Response.json(product);
      if (url.pathname === "/v1/checkouts") {
        if (init?.method === "POST") { const body = JSON.parse(String(init.body)); checkoutId = body.request_id; successUrl = body.success_url; }
        return Response.json({ id: "ch_456", mode: "test", status: completed ? "completed" : "pending", request_id: checkoutId, product: "prod_123", success_url: successUrl,
          checkout_url: "https://checkout.creem.io/pay/ch_456", ...(completed ? { subscription: "sub_123" } : {}) });
      }
      if (url.pathname === "/v1/subscriptions") return Response.json({ id: "sub_123", mode: "test", status: subscriptionStatus, product: "prod_123", metadata: { checkout_id: checkoutId }, current_period_end_date: "2026-12-01T00:00:00Z" });
      if (url.pathname === "/v1/subscriptions/sub_123/cancel") { cancellations += 1; assert.deepEqual(JSON.parse(String(init?.body)), { mode: "scheduled", onExecute: "cancel" }); subscriptionStatus = "scheduled_cancel"; return Response.json({ id: "sub_123", status: subscriptionStatus }); }
      if (url.pathname === "/v1/transactions/search") return Response.json({ items: [], pagination: { current_page: 1, total_pages: 1 } });
      if (url.pathname === "/v1/transactions" && !transactionAvailable) return new Response(null, { status: 503 });
      if (url.pathname === "/v1/transactions") return Response.json({ id: "tran_renewal", mode: "test", status: "paid", subscription: "sub_123", amount_paid: 1200, currency: "USD" });
      throw new Error("Unexpected Creem request");
    };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); } } });
    const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app: base, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), { ...base, async payment() { return payment; } }));
    const checkout = await payment.createCheckout({ driver: "creem", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "recurring", amount: { amount: 1200, currency: "USD" }, description: "Plan", interval: "month", trialDays: 7 }, idempotencyKey: "creem-trial", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" });
    assert.equal(checkout.status, "open");
    const notify = (event: object) => {
      const body = JSON.stringify(event);
      const signature = createHmac("sha256", "signing-secret").update(body).digest("hex");
      return gateway(new Request("http://service.test/_/public/payment/webhook?driver=creem", { method: "POST", headers: { "content-type": "application/json", "creem-signature": signature }, body }));
    };
    completed = true;
    assert.equal((await notify({ id: "evt_checkout", eventType: "checkout.completed", object: { id: "ch_456", mode: "test", request_id: checkout.id } })).status, 200);
    const row = await db.prepare("select id,status from payment_subscription where checkout_id=?").bind(checkout.id).first<{ id: string; status: string }>();
    assert.equal(row?.status, "trialing");
    assert.equal((await payment.getCheckout(checkout.id))?.status, "completed");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind(checkout.id).first<{ count: number }>())?.count, 0);
    subscriptionStatus = "active";
    const renewal = { id: "evt_renewal", eventType: "subscription.paid", object: { id: "sub_123", mode: "test", last_transaction_id: "tran_renewal" } };
    assert.equal((await notify(renewal)).status, 200);
    const failed = await db.prepare("select id,status from payment_webhook where driver='creem' and provider_event_id=?").bind("evt_renewal").first<{id: string; status: string}>();
    assert.equal(failed?.status, "retry");
    transactionAvailable = true;
    await payment.processWebhook(failed.id);
    assert.equal((await notify(renewal)).status, 200);
    await reconcileCreemPayments({ database: db, config, queue: runtime.queue }, Date.now());
    const checkpoint = await db.prepare("select reconcile_at,reconcile_error from payment_subscription where id=?").bind(row!.id).first<{reconcile_at: string; reconcile_error: string | null}>();
    assert.ok(checkpoint?.reconcile_at);
    assert.equal(checkpoint.reconcile_error, null);
    assert.deepEqual(await db.prepare("select status,amount,provider_charge_id from payment_charge where checkout_id=?").bind(checkout.id).first(), { status: "succeeded", amount: 1200, provider_charge_id: "tran_renewal" });
    assert.equal((await payment.getSubscription(row!.id))?.status, "active");
    const cancel = { subscriptionId: row!.id, when: "period_end" as const, idempotencyKey: "creem-cancel" };
    assert.equal((await payment.cancelSubscription(cancel)).cancelAtPeriodEnd, true);
    assert.equal((await payment.cancelSubscription(cancel)).cancelAtPeriodEnd, true);
    assert.equal(cancellations, 1);
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); }
}
