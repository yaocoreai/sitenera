import assert from "node:assert/strict";
import { createHash, createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import "@service/app/capabilities.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { appPayment } from "@service/app/payment.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createPaymentService } from "@service/common/payment/service.ts";
import { processWaffoWebhook, receiveWaffoWebhook } from "@service/common/payment/drivers/waffo-notifications.ts";
import type { Payment } from "@service/common/payment/contracts.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("generates a Waffo customer token only for an authorized checkout open", async () => {
  const directory = await mkdtemp(join(tmpdir(), "waffo-open-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const account = `MER_${"m".repeat(22)}`, store = `STO_${"s".repeat(22)}`, product = `PROD_${"p".repeat(22)}`, session = `CHK_${"c".repeat(22)}`;
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(directory, "cache") }) });
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.waffo", { visibility: "private", value: { enabled: true, mode: "test", accountId: account, apiKey: keys.privateKey, storeId: store, taxCategory: "saas" } });
    const order = `ORD_${"o".repeat(22)}`, providerPayment = `PAY_${"p".repeat(22)}`, ticket = `TKT_${"t".repeat(22)}`;
    let tokens = 0, checkoutId = "", refundCalls = 0;
    globalThis.fetch = async (request, init) => {
      const path = new URL(String(request)).pathname, body = JSON.parse(String(init?.body));
      if (path === "/v1/graphql" && String(body.query).includes("merchant(id:")) return Response.json({ data: { merchant: { id: account, storeMerchants: [{ store: { id: store } }] } } });
      if (path === "/v1/graphql" && String(body.query).includes("onetimeOrder(id:")) return Response.json({ data: { onetimeOrder: { id: order, status: "completed", testMode: true, orderMerchantExternalId: checkoutId, store: { id: store },
        priceSnapshot: { currency: "USD", total: "1.25" }, onetimeProduct: { id: product }, productVersion: { metadata: { checkoutId } }, payments: [{ id: providerPayment, status: "succeeded", amountDetails: { amount: "1.25", currency: "USD" } }] } } });
      if (path === "/v1/actions/onetime-product/create-product") return Response.json({ data: { product: { ...body, id: product } } });
      if (path === "/v1/actions/checkout/create-session") { checkoutId = body.orderMerchantExternalId; return Response.json({ data: { sessionId: session, checkoutUrl: `https://pancake.waffo.ai/store/demo/checkout/${session}`, expiresAt: "2099-01-01T00:00:00Z" } }); }
      if (path === "/v1/actions/auth/issue-session-token") { tokens++; return Response.json({ data: { token: "header.payload.signature", expiresAt: "2099-01-01T00:00:00Z" } }); }
      if (path === "/v1/actions/refund-ticket/create-ticket") {
        refundCalls++;
        const headers = new Headers(init?.headers), canonical = `POST\n${path}\n${headers.get("x-timestamp")}\n${createHash("sha256").update(String(init?.body)).digest("base64")}`;
        assert.equal(headers.get("x-merchant-id"), account);
        assert.equal(headers.get("authorization"), null);
        assert.ok(headers.get("x-idempotency-key"));
        assert.equal(createVerify("sha256").update(canonical).verify(keys.publicKey, headers.get("x-signature")!, "base64"), true);
        return Response.json({ data: { ticket: { id: ticket, status: "processing", subjectId: providerPayment, refundTicketMerchantExternalId: body.refundTicketMerchantExternalId } } });
      }
      throw new Error("Unexpected Waffo request");
    };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); } } });
    const app = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const subject = { kind: "member", id: "member" };
    const created = await payment.createCheckout({ driver: "waffo", subject, reference: { kind: "order", id: "order" }, purchase: { kind: "one_time", amount: { amount: 125, currency: "USD" }, description: "Product" }, idempotencyKey: "one", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" });
    assert.equal(created.status, "open");
    assert.equal(tokens, 0);
    assert.equal(await payment.getOwnedCheckout({ id: created.id, subject: { ...subject, id: "other" }, open: true }), null);
    assert.equal(tokens, 0);
    const read = await payment.getOwnedCheckout({ id: created.id, subject });
    assert.equal(read?.clientAction?.sdk, "waffo");
    assert.equal(tokens, 0);
    const opened = await payment.getOwnedCheckout({ id: created.id, subject, open: true });
    assert.equal(opened?.url, `https://pancake.waffo.ai/store/demo/checkout/${session}#token=header.payload.signature`);
    assert.equal(opened?.clientAction, undefined);
    assert.equal(tokens, 1);
    const stored = await db.prepare("select url,client_action from payment_checkout where id=?").bind(created.id).first<{ url: string | null; client_action: string }>();
    assert.equal(stored?.url, null);
    assert.equal(stored?.client_action.includes("header.payload.signature"), false);
    const missingAmountPayment = `PAY_${"x".repeat(22)}`;
    const missingAmountEvent = JSON.stringify({ id: missingAmountPayment, eventId: missingAmountPayment, eventType: "order.completed", storeId: store, mode: "test", data: { orderId: order, paymentId: missingAmountPayment, orderMerchantExternalId: checkoutId } });
    const missingTimestamp = Date.now(), missingSignature = createSign("sha256").update(`${missingTimestamp}.${missingAmountEvent}`).sign(keys.privateKey, "base64");
    const missing = await receiveWaffoWebhook({ database: db, config, queue: runtime.queue }, { body: new TextEncoder().encode(missingAmountEvent), headers: new Headers({ "x-waffo-signature": `t=${missingTimestamp},v1=${missingSignature}` }), publicKey: keys.publicKey });
    assert.deepEqual(await db.prepare("select status,error from payment_webhook where id=?").bind(missing.id).first(), { status: "needs_reconciliation", error: `Waffo did not report the charged amount for payment ${missingAmountPayment}, checkout ${checkoutId}` });
    assert.equal((await db.prepare("select reconcile_error from payment_checkout where id=?").bind(checkoutId).first<{ reconcile_error: string }>())?.reconcile_error, "Waffo charged amount requires reconciliation");
    await db.prepare("update payment_webhook set status='received',error=null where id=?").bind(missing.id).run();
    let releaseFailure!: () => void, enteredFailure!: () => void;
    const waitingFailure = new Promise<void>((resolve) => { releaseFailure = resolve; }), startedFailure = new Promise<void>((resolve) => { enteredFailure = resolve; });
    const failingConfig = { ...config, async get() { enteredFailure(); await waitingFailure; throw new Error("configuration unavailable"); } };
    const delayedFailure = processWaffoWebhook({ database: db, config: failingConfig, queue: runtime.queue }, missing.id);
    await startedFailure;
    await processWaffoWebhook({ database: db, config, queue: runtime.queue }, missing.id);
    releaseFailure();
    await assert.rejects(delayedFailure, /Waffo reconciliation failed/);
    assert.deepEqual(await db.prepare("select status,error from payment_webhook where id=?").bind(missing.id).first(), { status: "needs_reconciliation", error: `Waffo did not report the charged amount for payment ${missingAmountPayment}, checkout ${checkoutId}` });
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    const event = JSON.stringify({ id: providerPayment, eventId: providerPayment, eventType: "order.completed", storeId: store, mode: "test", data: { orderId: order, paymentId: providerPayment, orderMerchantExternalId: checkoutId, chargedAmount: "1.25", currency: "USD" } });
    const timestamp = Date.now(), signature = createSign("sha256").update(`${timestamp}.${event}`).sign(keys.privateKey, "base64");
    await receiveWaffoWebhook({ database: db, config, queue: runtime.queue }, { body: new TextEncoder().encode(event), headers: new Headers({ "x-waffo-signature": `t=${timestamp},v1=${signature}` }), publicKey: keys.publicKey });
    assert.equal((await payment.getCheckout(created.id))?.status, "completed");
    assert.equal((await db.prepare("select reconcile_error from payment_checkout where id=?").bind(checkoutId).first<{ reconcile_error: string | null }>())?.reconcile_error, null);
    const charge = await db.prepare("select id from payment_charge where checkout_id=?").bind(created.id).first<{ id: string }>();
    assert.ok(charge);
    const refund = await payment.createRefund({ chargeId: charge.id, amount: { amount: 50, currency: "USD" }, idempotencyKey: "partial" });
    assert.equal(refund.status, "pending");
    assert.equal((await payment.createRefund({ chargeId: charge.id, amount: { amount: 50, currency: "USD" }, idempotencyKey: "partial" })).id, refund.id);
    assert.equal(refundCalls, 1);
    assert.equal(tokens, 1, "merchant refunds do not request customer sessions");
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); db.close(); await rm(directory, { recursive: true, force: true }); }
});
