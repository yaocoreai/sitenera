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

export async function paddleWorkflow(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    const account = `ntfset_${"a".repeat(26)}`, transactionId = `txn_${"b".repeat(26)}`, eventId = `evt_${"c".repeat(26)}`;
    const adjustmentId = `adj_${"d".repeat(26)}`, itemId = `txnitm_${"e".repeat(26)}`;
    const secret = `pdl_ntfset_${"a".repeat(26)}_${"s".repeat(32)}`, clientToken = `test_${"t".repeat(27)}`;
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.paddle", { visibility: "private", value: { enabled: true, mode: "test", accountId: account, apiKey: "secret", webhookSecret: secret, clientToken, checkoutPage: "https://shop.example/pay", taxCategory: "saas" } });
    let checkoutId = "", returnUrl = "", completed = false, refunds = 0;
    globalThis.fetch = async (request, init) => {
      const url = new URL(String(request));
      assert.equal(url.origin, "https://sandbox-api.paddle.com");
      if (url.pathname === `/notification-settings/${account}`) return Response.json({ data: { id: account, type: "url" } });
      if (url.pathname === "/transactions") {
        const body = JSON.parse(String(init?.body));
        checkoutId = body.custom_data.checkout_id; returnUrl = body.custom_data.success_url;
      }
      if (url.pathname === "/adjustments") {
        refunds++;
        assert.deepEqual(JSON.parse(String(init?.body)).items, [{ item_id: itemId, type: "partial", amount: "50" }]);
        return Response.json({ data: { id: adjustmentId, status: "pending_approval", action: "refund", transaction_id: transactionId, currency_code: "USD", totals: { total: "50" } } });
      }
      if (url.pathname === "/transactions" || url.pathname === `/transactions/${transactionId}`) return Response.json({ data: {
        id: transactionId, origin: "api", status: completed ? "completed" : "draft", currency_code: "USD", custom_data: { checkout_id: checkoutId, success_url: returnUrl },
        checkout: { url: `https://shop.example/pay?_ptxn=${transactionId}` }, items: [{ quantity: 1, price: { tax_mode: "internal", unit_price: { amount: "125", currency_code: "USD" }, billing_cycle: null, trial_period: null } }],
        details: { totals: { grand_total: "125" }, line_items: [{ id: itemId }] },
      } });
      throw new Error(`Unexpected Paddle request ${url.pathname}`);
    };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); } } });
    const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app: base, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), { ...base, async payment() { return payment; } }));
    const checkout = await payment.createCheckout({ driver: "paddle", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "one_time", amount: { amount: 125, currency: "USD" }, description: "Product" }, idempotencyKey: "paddle-one", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" });
    assert.equal(checkout.status, "open");
    assert.equal(checkout.clientAction?.sdk, "paddle");
    assert.equal((await payment.getOwnedCheckout({ id: checkout.id, subject: { kind: "guest", id: subjectId }, open: true }))?.clientAction?.sdk, "paddle");
    assert.equal(checkout.clientAction?.data.clientToken, clientToken);
    completed = true;
    const timestamp = Math.floor(Date.now() / 1000), body = JSON.stringify({ event_id: eventId, event_type: "transaction.completed", data: { id: transactionId } });
    const signature = createHmac("sha256", secret).update(`${timestamp}:${body}`).digest("hex");
    const notify = () => gateway(new Request("http://service.test/_/public/payment/webhook?driver=paddle", { method: "POST", body, headers: { "content-type": "application/json", "paddle-signature": `ts=${timestamp};h1=${signature}` } }));
    assert.equal((await notify()).status, 200);
    assert.equal((await payment.getCheckout(checkout.id))?.status, "completed");
    assert.equal((await notify()).status, 200);
    const charge = await db.prepare("select id from payment_charge where checkout_id=?").bind(checkout.id).first<{ id: string }>();
    assert.ok(charge);
    const refund = await payment.createRefund({ chargeId: charge.id, amount: { amount: 50, currency: "USD" }, idempotencyKey: "paddle-partial" });
    assert.equal(refund.status, "pending");
    assert.equal((await payment.createRefund({ chargeId: charge.id, amount: { amount: 50, currency: "USD" }, idempotencyKey: "paddle-partial" })).id, refund.id);
    assert.equal(refunds, 1);
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); }
}
