import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { it } from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { signZPayParameters } from "@service/common/payment/drivers/zpay-signature.ts";

it("accepts raw webhooks and publishes payment events through Workers queues", async () => {
  const bundle = await build({
    stdin: { contents: `
      import { createWorkersFetchHandler, createWorkersQueueHandler } from "@sitenera/service/workers-entry.ts";
      import { handleServiceRequest } from "@sitenera/service/gateway.ts";
      import { resolveServiceAppContext } from "@sitenera/service/scope.ts";
      import { recordChargeObservation } from "@service/common/payment/charge.ts";
      import { paymentPublishEventJob } from "@service/common/payment/events.ts";
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        if (url.origin === "https://zpayz.cn" && url.searchParams.get("act") === "order") return Response.json({ code: 1, pid: "123", out_trade_no: "123456", trade_no: "zpay_trade", type: "alipay", status: 1, money: "5.00" });
        if (url.origin === "https://test-api.creem.io") {
          if (url.pathname === "/v1/webhooks/wh_123") return Response.json({ id: "wh_123", store_id: "sto_123", mode: "test" });
          if (url.pathname === "/v1/checkouts") return Response.json({ id: "ch_creem", mode: "test", status: "completed", request_id: "workers_creem_checkout", product: "prod_123", order: { id: "ord_123", transaction: "tran_creem" } });
          if (url.pathname === "/v1/products/prod_123") return Response.json({ id: "prod_123", mode: "test", price: 500, currency: "USD", billing_type: "onetime", tax_mode: "inclusive" });
          if (url.pathname === "/v1/transactions") return Response.json({ id: "tran_creem", mode: "test", status: "paid", order: "ord_123", amount_paid: 500, currency: "USD" });
          return new Response("Unexpected Creem request", { status: 404 });
        }
        if (url.origin === "https://api-m.sandbox.paypal.com") {
          if (url.pathname === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
          if (url.pathname === "/v1/notifications/verify-webhook-signature") return Response.json({ verification_status: "SUCCESS" });
          const unit = { reference_id: "workers_paypal_checkout", custom_id: "workers_paypal_checkout", payee: { merchant_id: "MERCHANT1" }, amount: { currency_code: "USD", value: "5.00" } };
          if (url.pathname === "/v2/checkout/orders/ORDER1") return Response.json({ id: "ORDER1", status: "APPROVED", purchase_units: [unit] });
          if (url.pathname === "/v2/checkout/orders/ORDER1/capture") return Response.json({ id: "ORDER1", status: "COMPLETED", purchase_units: [{ ...unit, payments: { captures: [{ id: "CAPTURE1", status: "COMPLETED", amount: { currency_code: "USD", value: "5.00" } }] } }] });
          return new Response("Unexpected PayPal request", { status: 404 });
        }
        if (url.origin !== "https://api.stripe.com") return originalFetch(input, init);
        const responses = {
          "/v1/account": { id: "acct_123" },
          "/v1/charges/ch_webhook": { id: "ch_webhook", livemode: false, status: "succeeded", paid: true, captured: true, amount: 500, amount_captured: 500, currency: "usd", payment_intent: "pi_webhook" },
          "/v1/payment_intents/pi_webhook": { id: "pi_webhook", livemode: false, amount: 500, amount_received: 500, currency: "usd", status: "succeeded", latest_charge: "ch_webhook", metadata: { checkout_id: "workers_webhook_checkout" } },
          "/v1/checkout/sessions/cs_webhook": { id: "cs_webhook", livemode: false, mode: "payment", payment_intent: "pi_webhook", currency: "usd", amount_total: 500, client_reference_id: "workers_webhook_checkout", metadata: { checkout_id: "workers_webhook_checkout" }, success_url: "https://site.test/success?payment_checkout=workers_webhook_checkout", cancel_url: "https://site.test/cancel?payment_checkout=workers_webhook_checkout" },
        };
        return responses[url.pathname] ? Response.json(responses[url.pathname]) : new Response("Unexpected provider request", { status: 404 });
      };
      const consume = createWorkersQueueHandler();
      export default { fetch: createWorkersFetchHandler(async (request, environment) => {
        const host = { environment, deployment: "workers", mode: "test" };
        if (new URL(request.url).pathname === "/test-charge") {
          const app = resolveServiceAppContext(host);
          const result = await recordChargeObservation({ database: await app.database(), queue: await app.queue() }, {
            driver: "stripe", account: "acct_123", mode: "test", checkoutId: "workers_checkout", providerChargeId: "ch_workers",
            amount: { amount: 500, currency: "USD" }, status: "succeeded",
          });
          return Response.json(result);
        }
        if (new URL(request.url).pathname === "/test-republish") {
          const app = resolveServiceAppContext(host);
          const objectId = new URL(request.url).searchParams.get("id");
          const receipt = await (await app.queue()).enqueue({ job: paymentPublishEventJob, payload: {
            event: "payment.charge.succeeded", data: { objectId, version: 1, subject: { kind: "member", id: "worker_member" }, reference: { kind: "example.order", id: "11111111-1111-4111-8111-111111111111" } },
          } });
          return Response.json(receipt);
        }
        return handleServiceRequest(request, host);
      }), async queue(batch, environment, context) {
        await consume(batch, environment, context);
        for (const message of batch.messages) {
          if (message.body?.kind === "job") await environment.DB.prepare("insert into payment_test_deliveries (job_id) values (?)").bind(message.body.jobId).run();
        }
      } };
    `, resolveDir: process.cwd(), sourcefile: "payment-workers-test.ts", loader: "ts" },
    bundle: true, write: false, format: "esm", platform: "browser", conditions: ["workerd", "worker"], external: ["node:*", "crypto", "@astrojs/cloudflare/handler"], alias: { "@theme": "./packages/theme-lite", "@platform": "./packages/platform", "@service": "./packages/service", "@sitenera": "./apps/sitenera/src" },
  });
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, compatibilityDate: "2026-08-27", compatibilityFlags: ["nodejs_compat"], script: bundle.outputFiles[0]!.text,
    d1Databases: ["DB"], kvNamespaces: ["SERVICE_CACHE"], queueProducers: { QUEUE: "payment-test", QUEUE_DLQ: "payment-test-dlq" },
    queueConsumers: { "payment-test": { maxBatchSize: 10, maxBatchTimeout: 0, maxRetries: 3 } },
    bindings: { APP_NAME: "payment-test", APP_KEY: "0123456789abcdef0123456789abcdef", CRYPTO_DOMAIN_ANALYTICS_IDENTITY: "0123456789abcdef0123456789abcdef" },
  }));
  try {
    const db = createWorkersD1Database(await runtime.getD1Database("DB"));
    const statements = renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean);
    for (const sql of statements) await db.prepare(sql).run();
    await db.prepare("create table payment_test_deliveries (job_id text not null)").run();
    const now = new Date().toISOString();
    await db.prepare("insert into config_records (id,key,value_raw,encoding,visibility,version,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
      .bind("config-payment", "payment.driver.stripe", JSON.stringify({ enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }), "json-row", "private", now, now).run();
    const body = new TextEncoder().encode('{ "id":"evt_workers", "type":"customer.created", "livemode":false, "data":{"object":{"id":"cus_1"}} }');
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", "whsec_test").update(`${timestamp}.`).update(body).digest("hex");
    const send = (payload: Uint8Array, signed: string) => runtime.dispatchFetch("http://service.test/_/public/payment/webhook?driver=stripe", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": signed }, body: payload });
    assert.equal((await send(body, "bad")).status, 400);
    assert.equal((await send(body, `t=${timestamp},v1=${signature}`)).status, 200);
    assert.equal((await send(body, `t=${timestamp},v1=${signature}`)).status, 200);
    const changed = new Uint8Array(body.length + 1);
    changed.set(body);
    changed[body.length] = 0x20;
    assert.equal((await send(changed, `t=${timestamp},v1=${signature}`)).status, 400);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook where provider_event_id=?").bind("evt_workers").first<{ count: number }>())?.count, 1);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key='payment.process-webhook'").first<{ count: number }>())?.count, 1);
    await db.prepare("insert into config_records (id,key,value_raw,encoding,visibility,version,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
      .bind("config-zpay", "payment.driver.zpay", JSON.stringify({ enabled: true, mode: "live", accountId: "123", apiKey: "secret", channel: "alipay", webhookOrigin: "https://site.test" }), "json-row", "private", now, now).run();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("123456", "zpay", "123", "live", "member", "worker_member", "order", "worker_order", "{}", 500, "CNY", "open", 1, now, now).run();
    const zpay = { pid: "123", type: "alipay", out_trade_no: "123456", trade_no: "zpay_trade", trade_status: "TRADE_SUCCESS", money: "5.00", name: "Product" };
    const zpayQuery = new URLSearchParams({ ...zpay, sign: signZPayParameters(zpay, "secret"), sign_type: "MD5" });
    const zpayResponse = await runtime.dispatchFetch(`http://service.test/_/public/payment/zpay-notify?${zpayQuery}`);
    assert.equal(zpayResponse.status, 200);
    assert.equal(await zpayResponse.text(), "success");
    assert.deepEqual(await db.prepare("select status,amount from payment_charge where provider_charge_id=?").bind("zpay_trade").first(), { status: "succeeded", amount: 500 });
    assert.equal((await db.prepare("select status from payment_checkout where id='123456'").first<{ status: string }>())?.status, "completed");
    assert.equal((await runtime.dispatchFetch(`http://service.test/_/public/payment/zpay-notify?${zpayQuery}`)).status, 200);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("zpay_trade").first<{ count: number }>())?.count, 1);
    await db.prepare("insert into config_records (id,key,value_raw,encoding,visibility,version,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
      .bind("config-paypal", "payment.driver.paypal", JSON.stringify({ enabled: true, mode: "test", accountId: "client", merchantId: "MERCHANT1", apiKey: "secret", webhookId: "WH-123" }), "json-row", "private", now, now).run();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("workers_paypal_checkout", "paypal", "client", "test", "member", "worker_member", "order", "worker_order", "{}", 500, "USD", "open", 1, "ORDER1", now, now).run();
    const paypalBody = JSON.stringify({ id: "PAYPALEVENT1", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: "ORDER1" } });
    const paypalHeaders = { "content-type": "application/json", "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "transmission", "paypal-transmission-sig": "signature", "paypal-transmission-time": "2026-01-01T00:00:00Z" };
    assert.equal((await runtime.dispatchFetch("http://service.test/_/public/payment/webhook?driver=paypal", { method: "POST", headers: paypalHeaders, body: paypalBody })).status, 200);
    assert.deepEqual(await db.prepare("select status,amount from payment_charge where provider_charge_id=?").bind("CAPTURE1").first(), { status: "succeeded", amount: 500 });
    assert.equal((await db.prepare("select status from payment_checkout where id='workers_paypal_checkout'").first<{ status: string }>())?.status, "completed");
    await db.prepare("insert into config_records (id,key,value_raw,encoding,visibility,version,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
      .bind("config-creem", "payment.driver.creem", JSON.stringify({ enabled: true, mode: "test", accountId: "sto_123", apiKey: "secret", webhookId: "wh_123", webhookSecret: "signing-secret", taxCategory: "saas" }), "json-row", "private", now, now).run();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,provider_checkout_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("workers_creem_checkout", "creem", "sto_123", "test", "member", "worker_member", "order", "worker_order", '{"kind":"one_time"}', 500, "USD", "open", 1, "ch_creem", now, now).run();
    const creemBody = JSON.stringify({ id: "evt_creem", eventType: "checkout.completed", object: { id: "ch_creem", mode: "test", request_id: "workers_creem_checkout" } });
    const creemSignature = createHmac("sha256", "signing-secret").update(creemBody).digest("hex");
    assert.equal((await runtime.dispatchFetch("http://service.test/_/public/payment/webhook?driver=creem", { method: "POST", headers: { "content-type": "application/json", "creem-signature": creemSignature }, body: creemBody })).status, 200);
    assert.deepEqual(await db.prepare("select status,amount from payment_charge where provider_charge_id=?").bind("tran_creem").first(), { status: "succeeded", amount: 500 });
    assert.equal((await db.prepare("select status from payment_checkout where id='workers_creem_checkout'").first<{ status: string }>())?.status, "completed");
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at,provider_checkout_id,return_url,cancel_url) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("workers_webhook_checkout", "stripe", "acct_123", "test", "member", "worker_member", "example.order", "worker_order", '{"kind":"one_time"}', 500, "USD", "completed", 1, now, now, "cs_webhook", "https://site.test/success", "https://site.test/cancel").run();
    const chargeBody = new TextEncoder().encode(JSON.stringify({ id: "evt_workerscharge", type: "charge.succeeded", livemode: false, data: { object: { id: "ch_webhook" } } }));
    const chargeSignature = createHmac("sha256", "whsec_test").update(`${timestamp}.`).update(chargeBody).digest("hex");
    assert.equal((await send(chargeBody, `t=${timestamp},v1=${chargeSignature}`)).status, 200);
    assert.deepEqual(await db.prepare("select status,amount from payment_charge where provider_charge_id=?").bind("ch_webhook").first(), { status: "succeeded", amount: 500 });
    assert.equal((await db.prepare("select status from payment_webhook where provider_event_id=?").bind("evt_workerscharge").first<{ status: string }>())?.status, "processed");
    assert.equal((await send(chargeBody, `t=${timestamp},v1=${chargeSignature}`)).status, 200);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_webhook").first<{ count: number }>())?.count, 1);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("workers_checkout", "stripe", "acct_123", "test", "member", "worker_member", "example.order", "11111111-1111-4111-8111-111111111111", "{}", 500, "USD", "completed", 1, now, now).run();
    const first = await runtime.dispatchFetch("http://service.test/test-charge");
    assert.equal(first.status, 200);
    const charge = await first.json() as { id: string; changed: boolean };
    assert.equal(charge.changed, true);
    const second = await runtime.dispatchFetch("http://service.test/test-charge");
    assert.equal(second.status, 200);
    assert.equal((await second.json() as { id: string; changed: boolean }).changed, false);
    let published = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const record = await db.prepare("select id from event_log where event_key=? and dedupe_key=?").bind("payment.charge.succeeded", `${charge.id}:1`).first();
      const completed = await db.prepare("select id from queue_job_records where job_key='payment.publish-event' and status='completed' and payload like ?").bind(`%${charge.id}%`).first();
      if (record && completed) { published = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(published, true, "Workers queue should publish the committed payment event");
    const job = await db.prepare("select id,trace_id,attempt_count from queue_job_records where job_key='payment.publish-event' and status='completed' and payload like ?")
      .bind(`%${charge.id}%`).first<{ id: string; trace_id: string; attempt_count: number }>();
    assert.ok(job);
    await (await runtime.getQueueProducer("QUEUE")).send({ kind: "job", delivery: "persistent", jobId: job.id, traceId: job.trace_id });
    let deliveredTwice = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const deliveries = await db.prepare("select count(*) as count from payment_test_deliveries where job_id=?").bind(job.id).first<{ count: number }>();
      if ((deliveries?.count ?? 0) >= 1) { deliveredTwice = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(deliveredTwice, true, "duplicate message should reach the Workers consumer");
    assert.equal((await db.prepare("select attempt_count from queue_job_records where id=?").bind(job.id).first<{ attempt_count: number }>())?.attempt_count, job.attempt_count);
    const republishResponse = await runtime.dispatchFetch(`http://service.test/test-republish?id=${encodeURIComponent(charge.id)}`);
    assert.equal(republishResponse.status, 200);
    const republish = await republishResponse.json() as { jobId: string };
    let republished = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const completed = await db.prepare("select id from queue_job_records where id=? and status='completed'").bind(republish.jobId).first();
      if (completed) { republished = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(republished, true, "a second publish task should complete");
    assert.equal((await db.prepare("select count(*) as count from event_log where event_key=? and dedupe_key=?").bind("payment.charge.succeeded", `${charge.id}:1`).first<{ count: number }>())?.count, 1);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(charge.id).first<{ count: number }>())?.count, 1);
    const large = new Uint8Array(1024 * 1024 + 1).fill(0x61);
    assert.equal((await send(large, `t=${timestamp},v1=${signature}`)).status, 413);
  } finally { await runtime.dispose(); }
});
