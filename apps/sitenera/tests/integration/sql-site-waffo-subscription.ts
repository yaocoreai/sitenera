import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { reconcileWaffoPayments } from "@service/common/payment/drivers/waffo-notifications.ts";
import { reconcileWaffoSubscription } from "@service/common/payment/drivers/waffo-subscription.ts";
import { waffoBusinessEventId } from "@service/common/payment/drivers/waffo-payment-evidence.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseWaffoSubscription(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); } } });
    const account = `MER_${"m".repeat(22)}`, id = `ORD_${"w".repeat(22)}`, at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("waffo-subscription", "waffo", account, "test", "guest", subjectId, "order", "order", '{"kind":"recurring","interval":"month","trialDays":7}', 125, "USD", "open", 1, at, at).run();
    const remote: Record<string, unknown> = { id, status: "trialing", orderMerchantExternalId: "waffo-subscription", billingPeriod: "monthly", currentPeriodStart: "2027-01-01T00:00:00Z", currentPeriodEnd: "2027-01-08T00:00:00Z",
      subscriptionProduct: { id: `PROD_${"p".repeat(22)}` }, productVersion: { metadata: { checkoutId: "waffo-subscription" } }, priceSnapshot: { currency: "USD", specialPhaseDays: 7, regularPhase: { total: "1.25" }, specialPhase: { total: "0.00" } }, payments: [] };
    const input = { account, mode: "test" as const, providerSubscriptionId: id, reader: { getSubscription: async () => remote } }, deps = { database: db, queue: runtime.queue };
    await assert.rejects(() => reconcileWaffoSubscription(deps, { ...input, expectedCheckoutId: "wrong-checkout" }), /association mismatch/);
    assert.equal((await db.prepare("select count(*) as count from payment_subscription where checkout_id='waffo-subscription'").first<{ count: number }>())?.count, 0);
    assert.equal((await db.prepare("select status from payment_checkout where id='waffo-subscription'").first<{ status: string }>())?.status, "open");
    remote.status = "pending";
    assert.equal((await reconcileWaffoSubscription(deps, input)).status, "pending");
    assert.equal((await db.prepare("select status from payment_checkout where id='waffo-subscription'").first<{ status: string }>())?.status, "open");
    remote.status = "trialing";
    assert.equal((await reconcileWaffoSubscription(deps, input)).status, "trialing");
    remote.status = "canceled";
    await assert.rejects(() => reconcileWaffoSubscription(deps, { ...input, expectedCheckoutId: "wrong-checkout" }), /association mismatch/);
    assert.equal((await db.prepare("select status from payment_subscription where checkout_id='waffo-subscription'").first<{ status: string }>())?.status, "trialing");
    remote.status = "trialing";
    assert.equal((await db.prepare("select status from payment_checkout where id='waffo-subscription'").first<{ status: string }>())?.status, "completed");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id='waffo-subscription'").first<{ count: number }>())?.count, 0);
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; }), started = new Promise<void>((resolve) => { entered = resolve; });
    const staleRemote = structuredClone(remote);
    const stale = reconcileWaffoSubscription(deps, { ...input, reader: { getSubscription: async () => { entered(); await waiting; return staleRemote; } } });
    await started;
    remote.status = "canceling";
    remote.payments = [{ status: "succeeded", amountDetails: { amount: "0.00", currency: "USD" }, snapshotAmountDetails: { total: "1.25" } }];
    const canceledTrial = await reconcileWaffoSubscription(deps, input);
    assert.equal(canceledTrial.status, "trialing");
    assert.equal(canceledTrial.cancelAtPeriodEnd, true);
    release();
    await assert.rejects(stale, /subscription changed during reconciliation/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id='waffo-subscription'").first<{ count: number }>())?.count, 0);
    remote.status = "active";
    await assert.rejects(() => reconcileWaffoSubscription(deps, input), /payment state is incomplete/);
    remote.payments = [{ status: "succeeded", amountDetails: { amount: "1.25", currency: "USD" }, snapshotAmountDetails: { total: "1.25" } }];
    assert.equal((await reconcileWaffoSubscription(deps, input)).status, "active");
    remote.status = "canceling";
    assert.equal((await reconcileWaffoSubscription(deps, input)).cancelAtPeriodEnd, true);
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const store = `STO_${"s".repeat(22)}`, payment = `PAY_${"p".repeat(22)}`, laterPayment = `PAY_${"q".repeat(22)}`;
    let includeLaterPayment = false, paginated = false;
    await config.set("payment.driver.waffo", { visibility: "private", value: { enabled: true, mode: "test", accountId: account, apiKey: keys.privateKey, storeId: store, taxCategory: "saas" } });
    const fetchMock: typeof fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as { query: string; variables: { offset?: number } }, query = request.query;
      if (query.includes("merchant(id:")) return Response.json({ data: { merchant: { id: account, storeMerchants: [{ store: { id: store } }] } } });
      if (query.includes("subscriptionOrder(id:")) return Response.json({ data: { subscriptionOrder: { ...remote, testMode: true, store: { id: store } } } });
      if (query.includes("payments(filter:")) {
        const ids = paginated ? (request.variables.offset === 0 ? [`PAY_${"x".repeat(22)}`, ...Array.from({ length: 19 }, (_, index) => `PAY_${String(index).padStart(22, "0")}`)] : [laterPayment]) : [payment, ...(includeLaterPayment ? [laterPayment] : [])];
        return Response.json({ data: { payments: ids.map((paymentId, index) => ({ id: paymentId, orderId: id, status: paginated && request.variables.offset === 0 && index > 0 ? "pending" : "succeeded", amountDetails: { amount: "1.25", currency: "USD" }, snapshotAmountDetails: { total: "1.25", currency: "USD" } })) } });
      }
      throw new Error("Unexpected Waffo query");
    };
    const reconcileAt = Date.now();
    await assert.rejects(() => reconcileWaffoPayments({ ...deps, config }, reconcileAt, { fetch: fetchMock }), /Waffo reconciliation failed/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id='waffo-subscription'").first<{ count: number }>())?.count, 0);
    const eventKey = await waffoBusinessEventId("subscription.payment_succeeded", payment);
    await db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)")
      .bind("event-without-amount", "waffo", account, "test", eventKey, "subscription.payment_succeeded", "retry", JSON.stringify({ paymentId: payment, checkoutId: "waffo-subscription" }), at, at).run();
    await db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)")
      .bind("later-event", "waffo", account, "test", await waffoBusinessEventId("subscription.payment_succeeded", laterPayment), "subscription.payment_succeeded", "received", JSON.stringify({ paymentId: laterPayment, checkoutId: "waffo-subscription", chargedAmount: "1.25", currency: "USD" }), at, at).run();
    includeLaterPayment = true;
    await assert.rejects(() => reconcileWaffoPayments({ ...deps, config }, reconcileAt + 16 * 60_000, { fetch: fetchMock }), /Waffo reconciliation failed/);
    assert.deepEqual(await db.prepare("select provider_charge_id from payment_charge where checkout_id='waffo-subscription'").first(), { provider_charge_id: laterPayment });
    assert.equal((await db.prepare("select reconcile_error from payment_subscription where checkout_id='waffo-subscription'").first<{ reconcile_error: string }>())?.reconcile_error, "One or more Waffo payments require reconciliation");
    await db.prepare("update payment_webhook set payload=? where id=?").bind(JSON.stringify({ paymentId: payment, checkoutId: "waffo-subscription", chargedAmount: "1.25", currency: "USD" }), "event-without-amount").run();
    await reconcileWaffoPayments({ ...deps, config }, reconcileAt + 32 * 60_000, { fetch: fetchMock });
    assert.deepEqual((await db.prepare("select provider_charge_id,amount,status from payment_charge where checkout_id='waffo-subscription' order by provider_charge_id").all()).results, [{ provider_charge_id: payment, amount: 125, status: "succeeded" }, { provider_charge_id: laterPayment, amount: 125, status: "succeeded" }]);
    assert.equal((await db.prepare("select reconcile_error from payment_subscription where checkout_id='waffo-subscription'").first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    paginated = true;
    await assert.rejects(() => reconcileWaffoPayments({ ...deps, config }, reconcileAt + 48 * 60_000, { fetch: fetchMock }), /Waffo reconciliation failed/);
    assert.deepEqual(await db.prepare("select reconcile_cursor,reconcile_pass_error from payment_subscription where checkout_id='waffo-subscription'").first(), { reconcile_cursor: "20", reconcile_pass_error: 1 });
    await reconcileWaffoPayments({ ...deps, config }, reconcileAt + 64 * 60_000, { fetch: fetchMock });
    assert.deepEqual(await db.prepare("select reconcile_cursor,reconcile_pass_error,reconcile_error from payment_subscription where checkout_id='waffo-subscription'").first(), { reconcile_cursor: null, reconcile_pass_error: 0, reconcile_error: "One or more Waffo payments require reconciliation" });
    remote.priceSnapshot = { currency: "USD", specialPhaseDays: 7, regularPhase: { total: "1.30" }, specialPhase: { total: "0.00" } };
    await assert.rejects(() => reconcileWaffoSubscription(deps, input), /price mismatch/);
  } finally { await transport.close?.(); }
}
