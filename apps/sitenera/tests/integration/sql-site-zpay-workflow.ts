import { processZPayWebhook } from "@service/common/payment/drivers/zpay-webhook.ts";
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
import { defineBackgroundContribution, defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { defineEventSubscriber } from "@service/common/event/definition.ts";
import { defineSubscriberHandler } from "@service/common/queue/handler.ts";
import { defineSubscriberModule } from "@service/common/queue/module.ts";
import { createPaymentService, getPaymentChargeSucceededEvent } from "@service/common/payment/service.ts";
import { signZPayParameters } from "@service/common/payment/drivers/zpay-signature.ts";
import { reconcileZPayOrders } from "@service/common/payment/drivers/zpay-webhook.ts";
import type { Payment } from "@service/common/payment/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";

export async function zpayWorkflow(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  try {
    await config.set("payment.currency", { visibility: "private", value: "CNY" });
    await config.set("payment.driver.zpay", { visibility: "private", value: { enabled: true, mode: "live", accountId: "123", apiKey: "private_zpay_credential", channel: "alipay", webhookOrigin: "https://shop.example" } });
    const orders = new Map<string, string>();
    let refunds = 0;
    globalThis.fetch = async (request, init) => {
      const url = new URL(String(request));
      assert.equal(url.origin, "https://zpayz.cn");
      if (url.searchParams.get("act") === "balance") return Response.json({ code: 1, balance: "0.00" });
      if (url.searchParams.get("act") === "order") {
        const id = url.searchParams.get("out_trade_no")!;
        return Response.json({ code: 1, pid: "123", out_trade_no: id, trade_no: orders.get(id), type: "alipay", status: 1, money: "10.00" });
      }
      if (url.searchParams.get("act") === "refund") {
        assert.equal(init?.method, "POST");
        const body = new URLSearchParams(String(init?.body));
        assert.equal(body.get("money"), "10.00");
        assert.equal(body.get("trade_no"), "trade1");
        refunds += 1;
        return Response.json({ code: 1 });
      }
      throw new Error("Unexpected request");
    };
    const event = getPaymentChargeSucceededEvent();
    const subscriber = defineEventSubscriber({ key: "business.zpay", event, replaySafety: "idempotent", maxAttempts: 4 });
    let notified = 0;
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
      defineBackgroundModule("business", defineBackgroundContribution({ subscribers: [defineSubscriberModule({ definition: subscriber,
        loadHandler: async () => defineSubscriberHandler(subscriber, { required: [], create: () => async (payload) => {
          const row = await db.prepare("select c.status from payment_charge p join payment_checkout c on c.id=p.checkout_id where p.id=?").bind(payload.objectId).first<{ status: string }>();
          assert.equal(row?.status, "completed");
          notified += 1;
        } }) })] })),
    ]) });
    let payment!: Payment;
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "payment") return payment; throw new Error(`Unexpected capability ${name}`); },
    } });
    const base = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://shop.example"] }, database: db });
    payment = createPaymentService({ database: db, config, queue: runtime.queue, app: base, registry: appPayment, allowedOrigins: ["https://shop.example"] });
    const app = { ...base, async payment() { return payment; } };
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), app));
    const input = { driver: "zpay", subject: { kind: "guest", id: subjectId }, reference: { kind: "order", id: "order" }, purchase: { kind: "one_time" as const, amount: { amount: 1000, currency: "CNY" }, description: "Product" }, idempotencyKey: "zpay-one", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel" };
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await assert.rejects(() => payment.createCheckout(input), /Invalid ZPAY checkout/);
    await config.set("payment.currency", { visibility: "private", value: "CNY" });
    await assert.rejects(() => payment.validateNewCheckout({ ...input, returnUrl: "https://shop.example/return?source=site" }), /return URL/);
    assert.equal((await db.prepare("select count(*) as count from payment_checkout where driver='zpay' and subject_id=?").bind(subjectId).first<{ count: number }>())?.count, 0);
    const checkout = await payment.createCheckout({ ...input, purchase: { ...input.purchase, amount: { amount: 1000, currency: "USD" } } });
    assert.equal(checkout.status, "open");
    await assert.rejects(payment.createCheckout({ ...input, idempotencyKey: "zpay-recurring", purchase: { ...input.purchase, kind: "recurring", interval: "month" } }), /unsupported/i);
    assert.match(checkout.id, /^[1-9]\d{31}$/);
    assert.equal((await payment.createCheckout(input)).id, checkout.id);
    await config.set("payment.currency", { visibility: "private", value: "CNY" });
    await config.set("payment.driver.zpay", { visibility: "private", value: { enabled: true, mode: "live", accountId: "123", apiKey: "private_zpay_credential", channel: "wxpay", webhookOrigin: "https://shop.example" } });
    orders.set(checkout.id, "trade1");
    const notification = { pid: "123", type: "alipay", out_trade_no: checkout.id, trade_no: "trade1", trade_status: "TRADE_SUCCESS", money: "10.00", name: "Product" };
    const query = new URLSearchParams({ ...notification, sign: signZPayParameters(notification, "private_zpay_credential"), sign_type: "MD5" });
    const notify = () => gateway(new Request(`http://service.test/_/public/payment/zpay-notify?${query}`));
    const response = await notify();
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "success");
    assert.equal((await payment.getCheckout(checkout.id))?.status, "completed");
    assert.equal((await payment.getOwnedCheckout({ id: checkout.id, subject: input.subject }))?.chargeStatus, "succeeded");
    assert.equal(notified, 1);
    const row = await db.prepare("select id from payment_charge where checkout_id=?").bind(checkout.id).first<{ id: string }>();
    assert.ok(row);
    const webhook = await db.prepare("select id from payment_webhook where driver='zpay' and provider_event_id=?").bind("trade1").first<{ id: string }>()
      ?? await db.prepare("select id from payment_webhook where driver='zpay' and payload like ?").bind("%" + checkout.id + "%").first<{ id: string }>();
    assert.ok(webhook);
    await db.prepare("update payment_webhook set status='received' where id=?").bind(webhook.id).run();
    const deps = { database: db, config, queue: runtime.queue };
    await assert.rejects(processZPayWebhook(deps, webhook.id, { fetch: async () => new Response(null, { status: 503 }) }), /reconciliation failed/i);
    assert.deepEqual(await db.prepare("select status from payment_webhook where id=?").bind(webhook.id).first(), { status: "retry" });
    await processZPayWebhook(deps, webhook.id);
    assert.equal((await notify()).status, 200);
    assert.equal(notified, 1);
    await assert.rejects(() => payment.createRefund({ chargeId: row.id, amount: { amount: 500, currency: "CNY" }, idempotencyKey: "zpay-partial" }), /unsupported/i);
    const refund = await payment.createRefund({ chargeId: row.id, idempotencyKey: "zpay-full" });
    assert.equal(refund.status, "succeeded");
    assert.equal(refunds, 1);
    assert.equal((await payment.createRefund({ chargeId: row.id, idempotencyKey: "zpay-full" })).id, refund.id);
    assert.equal(refunds, 1);
    assert.equal((await db.prepare("select provider_refund_id from payment_refund where id=?").bind(refund.id).first<{ provider_refund_id: string | null }>())?.provider_refund_id, null);
    await config.set("payment.currency", { visibility: "private", value: "CNY" });
    await config.set("payment.driver.zpay", { visibility: "private", value: { enabled: true, mode: "live", accountId: "123", apiKey: "private_zpay_credential", channel: "alipay", webhookOrigin: "https://shop.example" } });
    const another = await payment.createCheckout({ ...input, idempotencyKey: "zpay-two" });
    orders.set(another.id, "trade2");
    await db.prepare("update payment_checkout set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", another.id).run();
    await reconcileZPayOrders({ database: db, config, queue: runtime.queue }, Date.now());
    assert.equal((await payment.getCheckout(another.id))?.status, "completed");
    assert.equal(notified, 2);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind(another.id).first<{ count: number }>())?.count, 1);
    const drivers = await payment.describeDrivers();
    const zpay = drivers.find((item) => item.key === "zpay");
    assert.equal(zpay?.webhookPath, "/_/public/payment/zpay-notify");
    assert.equal(JSON.stringify(zpay).includes("private_zpay_credential"), false);
  } finally { globalThis.fetch = originalFetch; await transport.close?.(); }
}
