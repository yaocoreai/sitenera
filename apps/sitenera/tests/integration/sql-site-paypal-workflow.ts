import assert from "node:assert/strict";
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
import { reconcilePayPalPayments } from "@service/common/payment/drivers/paypal-notifications.ts";
import type { Payment } from "@service/common/payment/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function paypalWorkflow(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.paypal", { visibility: "private", value: { enabled: true, mode: "test", accountId: "client", merchantId: "MERCHANT1", apiKey: "secret", webhookId: "WH-123" } });
    let checkoutId = "";
    let completed = false;
    let captures = 0;
    let refunds = 0;
    globalThis.fetch = async (request, init) => {
      const url = new URL(String(request));
      assert.equal(url.origin, "https://api-m.sandbox.paypal.com");
      if (url.pathname === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
      if (url.pathname === "/v1/notifications/verify-webhook-signature") return Response.json({ verification_status: "SUCCESS" });
      if (url.pathname === "/v2/checkout/orders") checkoutId = JSON.parse(String(init?.body)).purchase_units[0].custom_id;
      if (url.pathname === "/v2/checkout/orders/ORDER1/capture") { captures += 1; completed = true; }
      if (url.pathname === "/v2/payments/captures/CAPTURE1/refund") { refunds += 1; return Response.json({ id: "REFUND1", status: "COMPLETED", amount: { currency_code: "USD", value: "0.50" } }); }
      if (url.pathname.startsWith("/v2/checkout/orders")) {
        const unit = { reference_id: checkoutId, custom_id: checkoutId, payee: { merchant_id: "MERCHANT1" }, amount: { currency_code: "USD", value: "1.25" }, ...(completed ? { payments: { captures: [{ id: "CAPTURE1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } }] } } : {}) };
        return Response.json({ id: "ORDER1", status: completed ? "COMPLETED" : url.pathname === "/v2/checkout/orders" ? "CREATED" : "APPROVED", purchase_units: [unit], links: [{ rel: "approve", href: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1" }] });
      }
      throw new Error("Unexpected PayPal request");
    };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); } } });
    const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app: base, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), { ...base, async payment() { return payment; } }));
    const checkout = await payment.createCheckout({ driver: "paypal", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "one_time", amount: { amount: 125, currency: "USD" }, description: "Product" }, idempotencyKey: "paypal-one", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" });
    assert.equal(checkout.status, "open");
    const event = JSON.stringify({ id: "EVENT1", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: "ORDER1" } });
    const notify = () => gateway(new Request("http://service.test/_/public/payment/webhook?driver=paypal", { method: "POST", body: event, headers: { "content-type": "application/json", "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "transmission", "paypal-transmission-sig": "signature", "paypal-transmission-time": "2026-01-01T00:00:00Z" } }));
    assert.equal((await notify()).status, 200);
    assert.equal((await payment.getCheckout(checkout.id))?.status, "completed");
    assert.equal((await notify()).status, 200);
    assert.equal(captures, 1);
    const charge = await db.prepare("select id from payment_charge where checkout_id=?").bind(checkout.id).first<{ id: string }>();
    assert.ok(charge);
    const refund = await payment.createRefund({ chargeId: charge.id, amount: { amount: 50, currency: "USD" }, idempotencyKey: "paypal-partial" });
    assert.equal(refund.status, "succeeded");
    assert.equal((await payment.createRefund({ chargeId: charge.id, amount: { amount: 50, currency: "USD" }, idempotencyKey: "paypal-partial" })).id, refund.id);
    assert.equal(refunds, 1);
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); }
}

export async function paypalWorkflowTrial(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.paypal", { visibility: "private", value: { enabled: true, mode: "test", accountId: "client", merchantId: "MERCHANT1", apiKey: "secret", webhookId: "WH-123" } });
    let plan: Record<string, unknown> = {}, checkoutId = "", state = "APPROVAL_PENDING", trial = true, refunds = 0, cancellations = 0, moreTransactions: "no" | "split" | "always" = "no", transactionRequests = 0, includeBadSale = false;
    globalThis.fetch = async (request, init) => {
      const url = new URL(String(request));
      if (url.pathname === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.pathname === "/v1/notifications/verify-webhook-signature") return Response.json({ verification_status: "SUCCESS" });
      if (url.pathname === "/v1/catalogs/products") return Response.json(body);
      if (url.pathname === "/v1/billing/plans") { plan = { ...body, id: "P-123" }; return Response.json(plan); }
      if (url.pathname === "/v1/billing/plans/P-123") return Response.json(plan);
      if (url.pathname === "/v1/billing/subscriptions") { checkoutId = body.custom_id; return Response.json({ id: "I-123", plan_id: "P-123", custom_id: checkoutId, status: state, links: [{ rel: "approve", method: "GET", href: "https://www.sandbox.paypal.com/checkoutnow?token=I-123" }] }); }
      if (url.pathname === "/v1/billing/subscriptions/I-123/cancel") { cancellations++; state = "CANCELLED"; return new Response(null, { status: 204 }); }
      if (url.pathname === "/v1/billing/subscriptions/I-123/transactions") {
        transactionRequests++;
        const span = Date.parse(url.searchParams.get("end_time")!) - Date.parse(url.searchParams.get("start_time")!);
        const incomplete = moreTransactions === "always" || (moreTransactions === "split" && span > 25 * 60_000);
        const transactions = [...(includeBadSale ? [{ id: "SALE-BAD", status: "COMPLETED" }, { id: "SALE-4", status: "COMPLETED" }] : []), { id: "SALE-2", status: "COMPLETED" }, { id: "SALE-3", status: "COMPLETED" }];
        return Response.json(incomplete ? { transactions: [], links: [{ rel: "next", href: "https://api-m.sandbox.paypal.com/next" }] } : { transactions, total_items: transactions.length, total_pages: 1 });
      }
      if (url.pathname === "/v1/billing/subscriptions/I-123") return Response.json({ id: "I-123", plan_id: "P-123", custom_id: checkoutId, status: state, billing_info: { next_billing_time: "2027-01-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: trial ? 0 : 1, cycles_remaining: trial ? 1 : 0 }] } });
      if (url.pathname === "/v1/payments/sale/SALE-1") return Response.json({ id: "SALE-1", billing_agreement_id: "I-123", state: "completed", amount: { currency: "USD", total: "12.00" } });
      if (url.pathname === "/v1/payments/sale/SALE-2") return Response.json({ id: "SALE-2", billing_agreement_id: "I-123", state: "completed", amount: { currency: "USD", total: "12.00" } });
      if (url.pathname === "/v1/payments/sale/SALE-3") return Response.json({ id: "SALE-3", billing_agreement_id: "I-123", state: "completed", amount: { currency: "USD", total: "12.00" } });
      if (url.pathname === "/v1/payments/sale/SALE-4") return Response.json({ id: "SALE-4", billing_agreement_id: "I-123", state: "completed", amount: { currency: "USD", total: "12.00" } });
      if (url.pathname === "/v1/payments/sale/SALE-1/refund") { refunds++; return Response.json({ id: "REFUND-1", sale_id: "SALE-1", state: "completed", amount: { currency: "USD", total: "2.00" } }); }
      throw new Error(`Unexpected PayPal request: ${url.pathname}`);
    };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); } } });
    const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app: base, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), { ...base, async payment() { return payment; } }));
    const checkout = await payment.createCheckout({ driver: "paypal", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "recurring", amount: { amount: 1200, currency: "USD" }, description: "Subscription", interval: "month", trialDays: 14 }, idempotencyKey: "paypal-recurring", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" });
    assert.equal(checkout.status, "open");
    const notify = (event: unknown) => gateway(new Request("http://service.test/_/public/payment/webhook?driver=paypal", { method: "POST", body: JSON.stringify(event), headers: { "content-type": "application/json", "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "transmission", "paypal-transmission-sig": "signature", "paypal-transmission-time": "2026-01-01T00:00:00Z" } }));
    state = "ACTIVE";
    assert.equal((await notify({ id: "EVENT-ACTIVE", event_type: "BILLING.SUBSCRIPTION.ACTIVATED", resource: { id: "I-123" } })).status, 200);
    const subscription = await db.prepare("select id,status from payment_subscription where checkout_id=?").bind(checkout.id).first<{ id: string; status: string }>();
    assert.equal(subscription?.status, "trialing");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind(checkout.id).first<{ count: number }>())?.count, 0);
    trial = false;
    const saleEvent = { id: "EVENT-SALE", event_type: "PAYMENT.SALE.COMPLETED", resource: { id: "SALE-1" } };
    assert.equal((await notify(saleEvent)).status, 200);
    assert.equal((await notify(saleEvent)).status, 200);
    const charges = await db.prepare("select id from payment_charge where checkout_id=?").bind(checkout.id).all<{ id: string }>();
    assert.equal(charges.results.length, 1);
    assert.equal((await payment.createRefund({ chargeId: charges.results[0]!.id, amount: { amount: 200, currency: "USD" }, idempotencyKey: "paypal-refund-sale" })).status, "succeeded");
    assert.equal(refunds, 1);
    await reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, Date.now() + 20 * 60_000);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind(checkout.id).first<{ count: number }>())?.count, 3);
    const cursor = await db.prepare("select reconcile_cursor from payment_subscription where id=?").bind(subscription!.id).first<{ reconcile_cursor: string }>();
    moreTransactions = "split";
    const requestsBeforeSplit = transactionRequests;
    await reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, Date.now() + 40 * 60_000);
    const splitCursor = await db.prepare("select reconcile_cursor from payment_subscription where id=?").bind(subscription!.id).first<{ reconcile_cursor: string }>();
    assert.ok(transactionRequests > requestsBeforeSplit + 1);
    assert.ok(Date.parse(splitCursor!.reconcile_cursor) > Date.parse(cursor!.reconcile_cursor));
    moreTransactions = "always";
    await assert.rejects(() => reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, Date.now() + 60 * 60_000), /PayPal reconciliation failed/);
    assert.deepEqual(await db.prepare("select reconcile_cursor from payment_subscription where id=?").bind(subscription!.id).first(), splitCursor);
    moreTransactions = "no";
    const scanAt = Date.now() + 80 * 60_000, old = new Date(scanAt - 40 * 24 * 60 * 60_000).toISOString();
    await db.prepare("update payment_checkout set created_at=? where id=?").bind(old, checkout.id).run();
    await db.prepare("update payment_subscription set reconcile_cursor=?,reconcile_failed_at=null where id=?").bind(old, subscription!.id).run();
    includeBadSale = true;
    await assert.rejects(() => reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, scanAt), /PayPal reconciliation failed/);
    assert.ok(await db.prepare("select id from payment_charge where provider_charge_id='sale:SALE-4'").first());
    const firstWindow = await db.prepare("select reconcile_cursor,reconcile_failed_at,reconcile_error from payment_subscription where id=?").bind(subscription!.id).first<{ reconcile_cursor: string; reconcile_failed_at: string; reconcile_error: string }>();
    assert.ok(Date.parse(firstWindow!.reconcile_cursor) > Date.parse(old));
    assert.equal(firstWindow!.reconcile_failed_at, old);
    assert.equal(firstWindow!.reconcile_error, "One or more PayPal transactions require reconciliation");
    includeBadSale = false;
    await reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, scanAt + 16 * 60_000);
    const rewind = await db.prepare("select reconcile_cursor,reconcile_failed_at,reconcile_error from payment_subscription where id=?").bind(subscription!.id).first<{ reconcile_cursor: string; reconcile_failed_at: string | null; reconcile_error: string }>();
    assert.equal(rewind!.reconcile_cursor, old);
    assert.equal(rewind!.reconcile_failed_at, null);
    assert.equal(rewind!.reconcile_error, "One or more PayPal transactions require reconciliation");
    await reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, scanAt + 32 * 60_000);
    await reconcilePayPalPayments({ database: db, config, queue: runtime.queue }, scanAt + 48 * 60_000);
    assert.equal((await db.prepare("select reconcile_error from payment_subscription where id=?").bind(subscription!.id).first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    await assert.rejects(payment.cancelSubscription({ subscriptionId: subscription!.id, when: "period_end", idempotencyKey: "paypal-unsupported" }), /not support|unsupported/i);
    assert.equal((await payment.cancelSubscription({ subscriptionId: subscription!.id, when: "now", idempotencyKey: "paypal-cancel" })).status, "canceled");
    assert.equal(cancellations, 1);
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); }
}
