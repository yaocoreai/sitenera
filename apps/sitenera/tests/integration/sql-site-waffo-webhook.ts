import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { receiveWaffoWebhook, processWaffoWebhook, reconcileWaffoPayments } from "@service/common/payment/drivers/waffo-notifications.ts";
import { reconcileWaffoRefund } from "@service/common/payment/drivers/waffo-refund.ts";
import { parseWaffoSourceSettings } from "@service/common/payment/drivers/waffo-config.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function exerciseWaffoWebhook(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const account = `MER_${"n".repeat(22)}`, store = `STO_${"s".repeat(22)}`, order = `ORD_${"o".repeat(22)}`, payment = `PAY_${"p".repeat(22)}`;
    await config.set("payment.driver.waffo", { visibility: "private", value: { enabled: true, mode: "test", accountId: account, apiKey: keys.privateKey, storeId: store, taxCategory: "saas" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return { processWebhook: async () => { throw new Error("not ready"); } }; throw new Error(`Unexpected capability ${name}`); } } });
    const now = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("waffo-checkout", "waffo", account, "test", "guest", subjectId, "order", "order", '{"kind":"one_time"}', 125, "USD", "unknown", 1, now, now).run();
    const timestamp = Date.now();
    const event = { id: "f6c6bcaf-8ef3-4c72-98e5-68b5c0b6fc1a", eventId: payment, eventType: "order.completed", storeId: store, mode: "test", data: { orderId: order, paymentId: payment, orderMerchantExternalId: "waffo-checkout", buyerEmail: "private@example.test", chargedAmount: "1.25", currency: "USD" } };
    const makeRequest = (value: unknown) => {
      const raw = JSON.stringify(value), signature = createSign("sha256").update(`${timestamp}.${raw}`).sign(keys.privateKey, "base64");
      return { body: new TextEncoder().encode(raw), headers: new Headers({ "x-waffo-signature": `t=${timestamp},v1=${signature}` }), publicKey: keys.publicKey };
    };
    const deps = { database: db, config, queue: runtime.queue };
    const jobCount = async () => Number((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.process-webhook'").first<{ count: number }>())?.count);
    const withoutAmount = { ...event, id: crypto.randomUUID(), eventId: "PAY_" + "u".repeat(22),
      data: { ...event.data, paymentId: "PAY_" + "u".repeat(22), chargedAmount: undefined } };
    const incomplete = await receiveWaffoWebhook(deps, makeRequest(withoutAmount));
    await processWaffoWebhook(deps, incomplete.id);
    assert.deepEqual(await db.prepare("select status from payment_webhook where id=?").bind(incomplete.id).first(), { status: "needs_reconciliation" });
    assert.deepEqual(await db.prepare("select reconcile_error from payment_checkout where id='waffo-checkout'").first(), { reconcile_error: "Waffo charged amount requires reconciliation" });
    const before = await jobCount();
    const first = await receiveWaffoWebhook(deps, makeRequest(event));
    assert.equal(first.duplicate, false);
    const saved = await db.prepare("select payload from payment_webhook where id=?").bind(first.id).first<{ payload: string }>();
    assert.deepEqual(JSON.parse(saved!.payload), { eventId: payment, orderId: order, checkoutId: "waffo-checkout", paymentId: payment, chargedAmount: "1.25", currency: "USD" });
    assert.equal(saved!.payload.includes("private@example.test"), false);
    assert.equal((await receiveWaffoWebhook(deps, makeRequest(event))).duplicate, true);
    assert.equal((await receiveWaffoWebhook(deps, makeRequest({ ...event, id: "other-delivery-id" }))).duplicate, true);
    await assert.rejects(() => receiveWaffoWebhook(deps, makeRequest({ ...event, data: { ...event.data, orderId: `ORD_${"x".repeat(22)}` } })), /Conflicting/);
    assert.equal(await jobCount(), before + 1);
    let correct = false;
    const fetchMock: typeof fetch = async (_url, init) => {
      const query = JSON.parse(String(init?.body)).query as string;
      if (query.includes("merchant(id:")) return Response.json({ data: { merchant: { id: account, storeMerchants: [{ store: { id: store } }] } } });
      if (query.includes("onetimeOrder")) return Response.json({ data: { onetimeOrder: { id: order, status: "completed", testMode: true, orderMerchantExternalId: "waffo-checkout", store: { id: store },
        priceSnapshot: { currency: "USD", total: correct ? "1.25" : "1.30" }, onetimeProduct: { id: `PROD_${"p".repeat(22)}` }, productVersion: { metadata: { checkoutId: "waffo-checkout" } }, payments: [{ id: payment, status: "succeeded", amountDetails: { amount: "1.25", currency: "USD" } }] } } });
      throw new Error("Unexpected Waffo query");
    };
    await assert.rejects(() => processWaffoWebhook(deps, first.id, { fetch: fetchMock }), /Waffo reconciliation failed/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id='waffo-checkout'").first<{ count: number }>())?.count, 0);
    correct = true;
    await processWaffoWebhook(deps, first.id, { fetch: fetchMock });
    assert.deepEqual(await db.prepare("select provider_charge_id,status,amount from payment_charge where checkout_id='waffo-checkout'").first(), { provider_charge_id: payment, status: "succeeded", amount: 125 });
    const charge = await db.prepare("select id from payment_charge where checkout_id='waffo-checkout'").first<{ id: string }>();
    const ticket = `TKT_${"t".repeat(22)}`;
    let remoteRefund = `REF_${"r".repeat(22)}`;
    await db.prepare("update payment_charge set refund_reserved=50 where id=?").bind(charge!.id).run();
    await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?)")
      .bind("waffo-refund", "waffo", account, "test", charge!.id, 50, "USD", "pending", 1, now, now).run();
    const settings = parseWaffoSourceSettings({ mode: "test", accountId: account, apiKey: keys.privateKey, storeId: store, taxCategory: "saas" });
    let refunded = false, correctRefund = false, ticketStatus = "approved", failedAttempt = false, refundPayment = payment, refundTicket = ticket;
    const refundFetch: typeof fetch = async (_url, init) => {
      const query = JSON.parse(String(init?.body)).query as string;
      if (query.includes("merchant(id:")) return Response.json({ data: { merchant: { id: account, storeMerchants: [{ store: { id: store } }] } } });
      assert.match(query, /refundTickets\s*\([^)]*\)[\s\S]*paymentId[\s\S]*versionData\s*\{\s*requestedAmount/);
      assert.doesNotMatch(query, /requestedAmountDetails/);
      return Response.json({ data: {
      refundTickets: [{ id: ticket, paymentId: payment, status: refunded ? "succeeded" : ticketStatus, refundTicketMerchantExternalId: "waffo-refund", versionData: { requestedAmount: { currency: "USD", amount: "0.50" } } }],
      refunds: refunded ? [{ id: remoteRefund, paymentId: refundPayment, ticketId: refundTicket, status: "succeeded", orderMerchantExternalId: "waffo-checkout", refundTicketMerchantExternalId: "waffo-refund", pspAmountDetails: { currency: "USD", amount: correctRefund ? "0.50" : "0.40" } }] : failedAttempt ? [{ id: remoteRefund, paymentId: refundPayment, ticketId: refundTicket, status: "failed", orderMerchantExternalId: "waffo-checkout", refundTicketMerchantExternalId: "waffo-refund" }] : [],
      } });
    };
    assert.equal((await reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: refundFetch })).status, "pending");
    for (ticketStatus of ["failed", "rejected", "cancelled", "succeeded"]) {
      assert.equal((await reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: refundFetch })).status, "pending");
      assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 0, refund_reserved: 50 });
    }
    ticketStatus = "failed";
    failedAttempt = true;
    assert.equal((await reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", eventId: remoteRefund, eventType: "refund.failed", fetch: refundFetch })).status, "pending");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 0, refund_reserved: 50 });
    refunded = true;
    await assert.rejects(() => reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: refundFetch }), /amount mismatch/);
    correctRefund = true;
    refundPayment = `PAY_${"x".repeat(22)}`;
    await assert.rejects(() => reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: refundFetch }), /association mismatch/);
    refundPayment = payment;
    refundTicket = `TKT_${"x".repeat(22)}`;
    await assert.rejects(() => reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: refundFetch }), /association mismatch/);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 0, refund_reserved: 50 });
    refundTicket = ticket;
    const tooManyRefunds: typeof fetch = async () => Response.json({ data: {
      refundTickets: [{ id: ticket, paymentId: payment, status: "succeeded", refundTicketMerchantExternalId: "waffo-refund", versionData: { requestedAmount: { currency: "USD", amount: "0.50" } } }],
      refunds: Array.from({ length: 100 }, () => ({ id: remoteRefund, paymentId: payment, ticketId: ticket, status: "succeeded", orderMerchantExternalId: "waffo-checkout", refundTicketMerchantExternalId: "waffo-refund", pspAmountDetails: { currency: "USD", amount: "0.50" } })),
    } });
    await assert.rejects(() => reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: tooManyRefunds }), /incomplete/);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 0, refund_reserved: 50 });
    const duplicateTickets: typeof fetch = async () => Response.json({ data: {
      refundTickets: [ticket, `TKT_${"y".repeat(22)}`].map((id) => ({ id, paymentId: payment, status: "succeeded", refundTicketMerchantExternalId: "waffo-refund", versionData: { requestedAmount: { currency: "USD", amount: "0.50" } } })),
      refunds: [],
    } });
    await assert.rejects(() => reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: duplicateTickets }), /unavailable/);
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 0, refund_reserved: 50 });
    assert.equal((await reconcileWaffoRefund(deps, { settings, refundId: "waffo-refund", fetch: refundFetch })).status, "succeeded");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 50, refund_reserved: 0 });
    const refundEvent = { ...event, eventType: "refund.succeeded", eventId: "invalid", data: { orderId: order, paymentId: payment, orderMerchantExternalId: "waffo-checkout", refundTicketMerchantExternalId: "waffo-refund", refundedAmount: "0.50", currency: "USD" } };
    await assert.rejects(() => receiveWaffoWebhook(deps, makeRequest(refundEvent)), /Invalid Waffo refund event/);
    remoteRefund = `RFD_${"r".repeat(22)}`;
    const refundNotification = await receiveWaffoWebhook(deps, makeRequest({ ...refundEvent, eventId: remoteRefund }));
    await processWaffoWebhook(deps, refundNotification.id, { fetch: refundFetch });
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(refundNotification.id).first<{ status: string }>())?.status, "processed");
    assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge where id=?").bind(charge!.id).first(), { refunded_amount: 50, refund_reserved: 0 });
    const old = new Date(Date.now() - 20 * 60_000).toISOString(), secondOrder = `ORD_${"q".repeat(22)}`, secondPayment = `PAY_${"q".repeat(22)}`;
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("missed", "waffo", account, "test", "guest", subjectId, "order", "order2", '{"kind":"one_time"}', 125, "USD", "open", 1, old, old).run();
    const recoveryFetch: typeof fetch = async (_url, init) => {
      const query = JSON.parse(String(init?.body)).query as string;
      if (query.includes("merchant(id:")) return Response.json({ data: { merchant: { id: account, storeMerchants: [{ store: { id: store } }] } } });
      if (query.includes("onetimeOrders(")) return Response.json({ data: { onetimeOrders: [{ id: secondOrder, status: "completed", orderMerchantExternalId: "missed" }] } });
      if (query.includes("onetimeOrder(id:")) return Response.json({ data: { onetimeOrder: { id: secondOrder, status: "completed", testMode: true, orderMerchantExternalId: "missed", store: { id: store },
        priceSnapshot: { currency: "USD", total: "1.25" }, onetimeProduct: { id: `PROD_${"q".repeat(22)}` }, productVersion: { metadata: { checkoutId: "missed" } }, payments: [{ id: secondPayment, status: "succeeded", amountDetails: { amount: "1.25", currency: "USD" } }] } } });
      throw new Error("Unexpected Waffo recovery query");
    };
    const reconcileAt = Date.now();
    await assert.rejects(() => reconcileWaffoPayments(deps, reconcileAt, { fetch: recoveryFetch }), /Waffo reconciliation failed/);
    assert.equal((await db.prepare("select status from payment_checkout where id='missed'").first<{ status: string }>())?.status, "open");
    assert.equal((await db.prepare("select reconcile_error from payment_checkout where id='missed'").first<{ reconcile_error: string }>())?.reconcile_error, "Waffo charged amount requires reconciliation");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id='missed'").first<{ count: number }>())?.count, 0);
    await receiveWaffoWebhook(deps, makeRequest({ ...event, eventId: secondPayment, data: { ...event.data, orderId: secondOrder, paymentId: secondPayment, orderMerchantExternalId: "missed" } }));
    await reconcileWaffoPayments(deps, reconcileAt + 16 * 60_000, { fetch: recoveryFetch });
    assert.equal((await db.prepare("select status from payment_checkout where id='missed'").first<{ status: string }>())?.status, "completed");
    assert.equal((await db.prepare("select reconcile_error from payment_checkout where id='missed'").first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    assert.equal((await db.prepare("select provider_charge_id from payment_charge where checkout_id='missed'").first<{ provider_charge_id: string }>())?.provider_charge_id, secondPayment);
  } finally { await transport.close?.(); }
}
