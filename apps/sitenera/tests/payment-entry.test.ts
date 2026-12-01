import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { appPayment } from "@service/app/payment.ts";
import { createPayment } from "@service/common/payment/capability.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { defineCapabilities, defineCapability } from "@service/common/capability/index.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { defineRouteMiddlewares, defineRouteScopeMiddlewares } from "@service/common/route/middleware.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("registers the payment capability and verifies raw webhooks through the HTTP gateway", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-entry-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: false, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const background = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return background.event; if (name === "queue") return background.queue; if (name === "database") return db; if (name === "config") return config; throw new Error(`Unknown ${name}`); },
    } });
    const app = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://site.test"] }, database: db,
      capabilities: defineCapabilities([
        defineCapability("config", () => config),
        defineCapability("queue", () => background.queue),
        defineCapability("payment", (app) => createPayment(app, appPayment)),
      ]),
    });
    assert.equal(await (await app.payment()).getCheckout("missing"), null);
    const waffoAccount = `MER_${"m".repeat(22)}`;
    const waffoKeys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    await config.set("payment.driver.waffo", { visibility: "private", value: { enabled: true, mode: "test", accountId: waffoAccount, apiKey: waffoKeys.privateKey, storeId: `STO_${"s".repeat(22)}`, taxCategory: "saas" } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("waffo_checkout", "waffo", waffoAccount, "test", "member", "m", "order", "o", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,refund_reserved,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("waffo_charge", "waffo", waffoAccount, "test", "waffo_checkout", `PAY_${"p".repeat(22)}`, 1000, "USD", 0, 200, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    await assert.rejects(() => app.payment().then((payment) => payment.createRefund({ chargeId: "waffo_charge", amount: { amount: 100, currency: "USD" }, idempotencyKey: "waffo-second-refund" })), /only one refund/);
    assert.equal((await db.prepare("select count(*) as count from payment_operation where idempotency_key=?").bind("waffo-second-refund").first<{ count: number }>())?.count, 0);
    await db.prepare("delete from payment_charge where id=?").bind("waffo_charge").run();
    await db.prepare("delete from payment_checkout where id=?").bind("waffo_checkout").run();
    await config.set("payment.driver.waffo", { visibility: "private", value: { enabled: false, mode: "test", accountId: waffoAccount, apiKey: waffoKeys.privateKey, storeId: `STO_${"s".repeat(22)}`, taxCategory: "saas" } });
    const runtime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), app);
    const gateway = createServiceGateway(runtime);
    const methodsDisabled = await runtime.call("GET public.payment.methods");
    assert.equal(methodsDisabled.result.type, "json");
    if (methodsDisabled.result.type === "json") assert.deepEqual(methodsDisabled.result.data, []);
    await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
    const methodsEnabled = await runtime.call("GET public.payment.methods");
    assert.equal(methodsEnabled.result.type, "json");
    if (methodsEnabled.result.type === "json") {
      assert.equal((methodsEnabled.result.data as { key: string }[])[0]?.key, "stripe");
      assert.equal(JSON.stringify(methodsEnabled.result.data).includes("secret"), false);
    }
    const payload = JSON.stringify({ id: "evt_http", type: "invoice.paid", livemode: false, data: { object: { id: "in_1" } } });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", "whsec_test").update(`${timestamp}.${payload}`).digest("hex");
    const request = (sig: string) => new Request("http://service.example/_/public/payment/webhook?driver=stripe", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: payload });
    assert.equal((await gateway(new Request("http://service.example/_/public/payment/webhook?driver=unknown", { method: "POST", headers: { "content-type": "application/json" }, body: payload }))).status, 400);
    assert.equal((await gateway(new Request("http://service.example/_/public/payment/webhook", { method: "POST", headers: { "content-type": "application/json" }, body: payload }))).status, 400);
    assert.equal((await gateway(request("bad"))).status, 400);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook").first<{ count: number }>())?.count, 0);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key=?").bind("payment.process-webhook").first<{ count: number }>())?.count, 0);
    assert.equal((await gateway(request(`t=${timestamp},v1=${signature}`))).status, 200);
    assert.equal((await gateway(request(`t=${timestamp},v1=${signature}`))).status, 200);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook where provider_event_id=?").bind("evt_http").first<{ count: number }>())?.count, 1);
    const oversizedPayload = JSON.stringify({ id: "evt_oversized", type: "invoice.paid", livemode: false, data: { object: { id: "in_1" } }, padding: "x".repeat(1024 * 1024) });
    const oversizedSignature = createHmac("sha256", "whsec_test").update(`${timestamp}.${oversizedPayload}`).digest("hex");
    const oversized = await gateway(new Request("http://service.example/_/public/payment/webhook?driver=stripe", { method: "POST",
      headers: { "content-type": "application/json", "content-length": "1", "stripe-signature": `t=${timestamp},v1=${oversizedSignature}` }, body: oversizedPayload }));
    assert.equal(oversized.status, 413);
    assert.equal((await db.prepare("select count(*) as count from payment_webhook where provider_event_id=?").bind("evt_oversized").first<{ count: number }>())?.count, 0);
    await assert.rejects(() => runtime.call("POST public.payment.webhook"), /Raw body is required/);
    await assert.rejects(() => runtime.call("GET admin.payment.checkout-list"), /Authentication is invalid/);
    await assert.rejects(() => runtime.call("GET admin.payment.statistics"), /Authentication is invalid/);
    await assert.rejects(() => runtime.call("GET admin.payment.failed-notification-list"), /Authentication is invalid/);
    await assert.rejects(() => runtime.call("GET admin.payment.failed-publication-list"), /Authentication is invalid/);
    await assert.rejects(() => runtime.call("POST admin.payment.invoice-draft"), /Not found/);
    await assert.rejects(() => runtime.call("POST admin.payment.invoice-send"), /Not found/);
    await assert.rejects(() => runtime.call("POST admin.payment.invoice-credit"), /Not found/);
    await assert.rejects(() => runtime.call("POST admin.payment.offer-bind"), /Not found/);
    await assert.rejects(() => runtime.call("PATCH admin.payment.offer-update"), /Not found/);
    await assert.rejects(() => runtime.call("GET admin.payment.offer-list"), /Not found/);
    await assert.rejects(() => runtime.call("POST admin.payment.refund"), /Not found/);
    await assert.rejects(() => runtime.call("GET admin.payment.invoice-list"), /Not found/);
    await assert.rejects(() => runtime.call("GET admin.payment.invoice-charge-list"), /Not found/);
    await assert.rejects(() => runtime.call("GET admin.payment.invoice-credit-list"), /Not found/);
    await assert.rejects(() => runtime.call("GET admin.payment.stripe-tax-status"), /Not found/);
    await assert.rejects(() => runtime.call("POST admin.payment.stripe-tax-preview"), /Not found/);
    const middlewares = defineRouteMiddlewares({ "test-admin": async (ctx, next) => {
      ctx.state.auth = { audience: "admin", sessionId: "session", accountId: "admin_1", expiresAt: "2099-01-01T00:00:00.000Z", user: { id: "admin_1", account: "admin", name: null, email: null, status: "active" }, variables: {} };
      return next();
    } });
    const adminRuntime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware: middlewares,
      scopes: defineRouteScopeMiddlewares(middlewares, { admin: ["test-admin"] }) }), app);
    await assert.rejects(() => runtime.call("GET admin.payment.driver-list"), /Authentication is invalid/);
    const statistics = await adminRuntime.call("GET admin.payment.statistics", { query: { mode: "live" } });
    assert.equal(statistics.result.type, "json");
    if (statistics.result.type === "json") assert.deepEqual((statistics.result.data as { money: unknown[] }).money, []);
    await assert.rejects(() => adminRuntime.call("GET admin.payment.statistics", { query: { kind: "not-a-kind" } }), /invalid/i);
    const driverList = await adminRuntime.call("GET admin.payment.driver-list");
    assert.equal(driverList.result.type, "json");
    if (driverList.result.type !== "json") throw new Error("Expected driver list");
    const [stripeSettings] = driverList.result.data as Array<{ key: string; version: number; secretsSet: string[] }>;
    assert.equal(stripeSettings?.key, "stripe");
    assert.deepEqual(stripeSettings?.secretsSet.sort(), ["apiKey", "webhookSecret"]);
    assert.equal(JSON.stringify(driverList.result.data).includes("sk_test_secret"), false);
    assert.equal(JSON.stringify(driverList.result.data).includes("whsec_test"), false);
    const driverCapabilities = driverList.result.data as Array<{ key: string; capabilities: { cancellation: string[] } }>;
    assert.deepEqual(driverCapabilities.find((driver) => driver.key === "paypal")?.capabilities.cancellation, ["now"]);
    assert.deepEqual(driverCapabilities.find((driver) => driver.key === "waffo")?.capabilities.cancellation, ["period_end"]);
    const settingsWrites = await Promise.allSettled([true, false].map((enabled) => adminRuntime.call("PATCH admin.payment.driver-update", { body: { driver: "stripe", version: stripeSettings!.version, values: { enabled, apiKey: "" } } })));
    assert.equal(settingsWrites.filter((item) => item.status === "fulfilled").length, 1);
    const conflict = settingsWrites.find((item) => item.status === "rejected");
    assert.equal(conflict?.status, "rejected");
    if (conflict?.status === "rejected") assert.deepEqual([conflict.reason.status, conflict.reason.code], [409, "payment_config_conflict"]);
    const saved = (await config.get("payment.driver.stripe"))?.value as Record<string, unknown>;
    assert.equal(saved.apiKey, "sk_test_secret");
    assert.equal(saved.webhookSecret, "whsec_test");
    const latest = await config.get("payment.driver.stripe");
    await assert.rejects(() => adminRuntime.call("PATCH admin.payment.driver-update", { body: { driver: "stripe", version: latest!.version, values: { unregistered: "secret" } } }), /Invalid payment request/);
    await assert.rejects(() => adminRuntime.call("PATCH admin.payment.driver-update", { body: { driver: "stripe", version: latest!.version, values: { mode: "invalid" } } }), /Invalid payment request/);
    await adminRuntime.call("PATCH admin.payment.driver-update", { body: { driver: "stripe", version: latest!.version, values: { enabled: true } } });
    const enabledRecord = await config.get("payment.driver.stripe");
    await adminRuntime.call("PATCH admin.payment.driver-update", { body: { driver: "stripe", version: enabledRecord!.version, values: { apiKey: null } } });
    assert.equal(Object.hasOwn((await config.get("payment.driver.stripe"))!.value as object, "apiKey"), false);
    const clearedRecord = await config.get("payment.driver.stripe");
    await adminRuntime.call("PATCH admin.payment.driver-update", { body: { driver: "stripe", version: clearedRecord!.version, values: { apiKey: "sk_test_secret" } } });
    const list = await adminRuntime.call("GET admin.payment.webhook-list");
    assert.equal(list.result.type, "json");
    if (list.result.type === "json") assert.equal((list.result.data as { total: number }).total, 1);
    await db.prepare("update payment_webhook set status='retry',error=? where provider_event_id=?").bind("Checkout payment is not ready for reconciliation", "evt_http").run();
    const retryList = await adminRuntime.call("GET admin.payment.webhook-list");
    assert.equal(retryList.result.type, "json");
    if (retryList.result.type === "json") {
      const [notification] = (retryList.result.data as { items: Array<Record<string, unknown>> }).items;
      assert.equal(notification?.status, "retry");
      assert.equal(notification?.error, "Checkout payment is not ready for reconciliation");
      assert.equal(Object.hasOwn(notification!, "payload"), false);
    }
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_admin", "stripe", "acct_123", "test", "member", "m_1", "order", "o_1", "{}", 1000, "USD", "completed", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("update payment_checkout set provider_checkout_id=? where id=?").bind("cs_admin", "co_admin").run();
    const completedCheckouts = await adminRuntime.call("GET admin.payment.checkout-list", { query: { status: "completed" } });
    assert.equal(completedCheckouts.result.type, "json");
    if (completedCheckouts.result.type === "json") {
      const page = completedCheckouts.result.data as { total: number; items: Array<{ id: string }> };
      assert.equal(page.total, 1);
      assert.equal(page.items[0]?.id, "co_admin");
    }
    const failedCheckouts = await adminRuntime.call("GET admin.payment.checkout-list", { query: { status: "failed" } });
    assert.equal(failedCheckouts.result.type, "json");
    if (failedCheckouts.result.type === "json") assert.equal((failedCheckouts.result.data as { total: number }).total, 0);
    await db.prepare("update payment_checkout set reconcile_error=? where id=?").bind("Waffo charged amount requires reconciliation", "co_admin").run();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_clear", "stripe", "acct_123", "test", "member", "m_2", "order", "o_2", "{}", 1000, "USD", "completed", 1, "2026-01-02", "2026-01-02").run();
    const needsReview = await adminRuntime.call("GET admin.payment.checkout-list", { query: { reconciliation: "needed", status: "completed", pageSize: "1" } });
    if (needsReview.result.type !== "json") throw new Error("Expected filtered checkouts");
    assert.deepEqual((needsReview.result.data as { items: Array<{ id: string }>; total: number }).items.map((item) => item.id), ["co_admin"]);
    assert.equal((needsReview.result.data as { total: number }).total, 1);
    const clearReview = await adminRuntime.call("GET admin.payment.checkout-list", { query: { reconciliation: "clear", pageSize: "1" } });
    if (clearReview.result.type !== "json") throw new Error("Expected filtered checkouts");
    assert.deepEqual((clearReview.result.data as { items: Array<{ id: string }> }).items.map((item) => item.id), ["co_clear"]);
    await db.prepare("delete from payment_checkout where id=?").bind("co_clear").run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("sub_local", "stripe", "acct_123", "test", "co_admin", "sub_admin", "{}", "active", 0, 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("update payment_subscription set reconcile_error=? where id=?").bind("One or more invoices require reconciliation", "sub_local").run();
    const needsSubscriptionReview = await adminRuntime.call("GET admin.payment.subscription-list", { query: { reconciliation: "needed", mode: "test" } });
    if (needsSubscriptionReview.result.type !== "json") throw new Error("Expected filtered subscriptions");
    assert.equal((needsSubscriptionReview.result.data as { total: number }).total, 1);
    const clearSubscriptionReview = await adminRuntime.call("GET admin.payment.subscription-list", { query: { reconciliation: "clear" } });
    if (clearSubscriptionReview.result.type !== "json") throw new Error("Expected filtered subscriptions");
    assert.equal((clearSubscriptionReview.result.data as { total: number }).total, 0);
    for (const [route, field, expected] of [["GET admin.payment.checkout-list", "provider_checkout_id", "cs_admin"], ["GET admin.payment.subscription-list", "provider_subscription_id", "sub_admin"]] as const) {
      const response = await adminRuntime.call(route);
      assert.equal(response.result.type, "json");
      if (response.result.type === "json") {
        const [record] = (response.result.data as { items: Array<Record<string, unknown>> }).items;
        assert.equal(record?.[field], expected);
        assert.deepEqual([record?.driver, record?.account, record?.mode], ["stripe", "acct_123", "test"]);
        if (route === "GET admin.payment.subscription-list") assert.equal(record?.reconcile_error, "One or more invoices require reconciliation");
      }
    }
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge_admin", "stripe", "acct_123", "test", "co_admin", "ch_admin", 1000, "USD", 0, "succeeded", 1, "2026-01-01", "2026-01-01").run();
    const charges = await adminRuntime.call("GET admin.payment.charge-list");
    assert.equal(charges.result.type, "json");
    if (charges.result.type === "json") {
      const [charge] = (charges.result.data as { items: Array<Record<string, unknown>> }).items;
      assert.equal(charge?.provider_charge_id, "ch_admin");
      assert.deepEqual([charge?.driver, charge?.account, charge?.mode], ["stripe", "acct_123", "test"]);
    }
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("charge_other", "stripe", "acct_other", "live", "co_admin", "ch_other", 800, "USD", 0, "failed", 1, "2026-01-02", "2026-01-02").run();
    const filteredCharges = await adminRuntime.call("GET admin.payment.charge-list", { query: { status: "succeeded", mode: "test", account: "acct_123", page: "1", pageSize: "1" } });
    assert.equal(filteredCharges.result.type, "json");
    if (filteredCharges.result.type === "json") {
      const page = filteredCharges.result.data as { total: number; items: Array<{ id: string }> };
      assert.equal(page.total, 1);
      assert.equal(page.items[0]?.id, "charge_admin");
    }
    const missingCharges = await adminRuntime.call("GET admin.payment.charge-list", { query: { id: "charge_admin", mode: "live" } });
    if (missingCharges.result.type === "json") assert.equal((missingCharges.result.data as { total: number }).total, 0);
    await db.prepare("delete from payment_charge where id=?").bind("charge_other").run();
    const at = "2026-01-03T00:00:00.000Z";
    await db.prepare("insert into payment_transition (id,object_id,version,event_key,created_at) values (?,?,?,?,?)").bind("transition-test", "charge_admin", 1, "payment.charge.succeeded", at).run();
    await db.prepare("insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,trace_id,created_at) values (?,?,1,?,?,'failed',?,?,?,?)")
      .bind("event-test", "payment.charge.succeeded", "{}", "[]", "charge_admin:1", at, "trace-test", at).run();
    await db.prepare("insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,'dead_letter',4,4,?,?,?)")
      .bind("delivery-test", "event-test", "orders.payment", "default", at, at, at).run();
    const notifications = await adminRuntime.call("GET admin.payment.notification-list", { query: { checkoutId: "co_admin" } });
    assert.equal(notifications.result.type, "json");
    if (notifications.result.type === "json") {
      const body = notifications.result.data as { items: Array<{ event: { deliveries: Array<{ id: string; status: string; attemptCount: number }> } }> };
      assert.deepEqual(body.items[0]?.event.deliveries.map((item) => [item.id, item.status, item.attemptCount]), [["delivery-test", "dead_letter", 4]]);
    }
    const attempts = await Promise.allSettled([1, 2].map(() => adminRuntime.call("POST admin.payment.notification-retry", { body: { checkoutId: "co_admin", deliveryId: "delivery-test" } })));
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
    await assert.rejects(() => adminRuntime.call("POST admin.payment.notification-retry", { body: { checkoutId: "co_admin", deliveryId: "delivery-test" } }), /cannot be retried/);
    await assert.rejects(() => adminRuntime.call("POST admin.payment.notification-retry", { body: { checkoutId: "missing", deliveryId: "delivery-test" } }), /notification not found/i);
    await db.prepare("insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?, ?,1,'dead_letter',?,?,4,4,'idempotent',?,?,?)")
      .bind("publication-test", "default", "payment.publish-event", "{}", at, at, "trace-publish", at, at).run();
    await db.prepare("insert into payment_transition (id,object_id,version,event_key,publication_job_id,created_at) values (?,?,?,?,?,?)")
      .bind("transition-publication", "charge_admin", 2, "payment.charge.succeeded", "publication-test", at).run();
    const failedPublications = await adminRuntime.call("GET admin.payment.failed-publication-list", { query: {} });
    if (failedPublications.result.type !== "json") throw new Error("Expected failed publications");
    assert.deepEqual((failedPublications.result.data as { items: Array<{ id: string; checkoutId: string }> }).items.map((item) => [item.id, item.checkoutId]), [["publication-test", "co_admin"]]);
    const focusedPublication = await adminRuntime.call("GET admin.payment.notification-list", { query: { checkoutId: "co_admin", jobId: "publication-test" } });
    if (focusedPublication.result.type !== "json") throw new Error("Expected focused publication");
    assert.deepEqual((focusedPublication.result.data as { items: Array<{ publication: { id: string } }> }).items.map((item) => item.publication.id), ["publication-test"]);
    await assert.rejects(() => adminRuntime.call("GET admin.payment.notification-list", { query: { checkoutId: "co_admin", jobId: "missing" } }), /notification not found/i);
    await assert.rejects(() => adminRuntime.call("GET admin.payment.notification-list", { query: { checkoutId: "co_admin", jobId: "publication-test", deliveryId: "delivery-test" } }), /Invalid payment request/i);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_other", "stripe", "acct_123", "test", "member", "m_other", "order", "o_other", "{}", 1000, "USD", "completed", 1, at, at).run();
    await assert.rejects(() => adminRuntime.call("GET admin.payment.notification-list", { query: { checkoutId: "co_other", jobId: "publication-test" } }), /notification not found/i);
    await db.prepare("delete from payment_checkout where id=?").bind("co_other").run();
    const pendingPublication = await adminRuntime.call("GET admin.payment.notification-list", { query: { checkoutId: "co_admin" } });
    if (pendingPublication.result.type === "json") {
      const items = (pendingPublication.result.data as { items: Array<{ publication: { id: string; status: string } | null }> }).items;
      assert.ok(items.some((item) => item.publication?.id === "publication-test" && item.publication.status === "dead_letter"));
    }
    await assert.rejects(() => adminRuntime.call("POST admin.payment.publication-retry", { body: { checkoutId: "missing", jobId: "publication-test" } }), /notification not found/i);
    const restarted = await adminRuntime.call("POST admin.payment.publication-retry", { body: { checkoutId: "co_admin", jobId: "publication-test" } });
    if (restarted.result.type === "json") assert.equal((restarted.result.data as { replayed: number }).replayed, 1);
    const clearedPublications = await adminRuntime.call("GET admin.payment.failed-publication-list", { query: {} });
    if (clearedPublications.result.type !== "json") throw new Error("Expected failed publications");
    assert.deepEqual((clearedPublications.result.data as { items: unknown[] }).items, []);
    await assert.rejects(() => adminRuntime.call("POST admin.payment.publication-retry", { body: { checkoutId: "co_admin", jobId: "publication-test" } }), /cannot be retried/);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith("/tax/settings")) return Response.json({ object: "tax.settings", livemode: false, status: "active", defaults: { tax_behavior: "inclusive", tax_code: "txcd_123" } });
      if (path.endsWith("/tax/registrations")) return Response.json({ has_more: false, data: [{ id: "taxreg_1", country: "US", country_options: { us: { state: "CA" } }, status: "active", livemode: false }] });
      if (path.endsWith("/tax/calculations")) return Response.json({ object: "tax.calculation", livemode: false, currency: "usd", amount_total: 1000, tax_amount_exclusive: 0, tax_amount_inclusive: 91, expires_at: 1999999999, tax_breakdown: [{ taxability_reason: "standard_rated" }] });
      if (path.endsWith("/customers")) return Response.json({ id: "cus_admin", livemode: false });
      if (path.endsWith("/invoiceitems")) return Response.json({ id: "ii_admin", customer: "cus_admin", invoice: "in_admin", livemode: false, amount: 1250, currency: "usd" });
      if (path.endsWith("/invoices")) return Response.json({ id: "in_admin", customer: "cus_admin", livemode: false, status: "draft", currency: "usd" });
      if (path.endsWith("/invoices/in_admin")) return Response.json({ id: "in_admin", customer: "cus_admin", livemode: false, status: "draft", currency: "usd", total: 1250, amount_paid: 0, amount_remaining: 1250 });
      if (path.endsWith("/invoices/in_admin/finalize") || path.endsWith("/invoices/in_admin/send")) return Response.json({ id: "in_admin", customer: "cus_admin", livemode: false, status: "open", currency: "usd", total: 1250, amount_paid: 0, amount_remaining: 1250 });
      if (path.endsWith("/refunds")) {
        const params = options?.body as URLSearchParams;
        return Response.json({ id: "re_admin", charge: "ch_admin", amount: 400, currency: "usd", status: "pending", metadata: { refund_id: params.get("metadata[refund_id]") } });
      }
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    try {
      const driverTest = await adminRuntime.call("POST admin.payment.driver-test", { body: { driver: "stripe" } });
      assert.equal(driverTest.result.type, "json");
      if (driverTest.result.type === "json") assert.deepEqual(driverTest.result.data, { accountId: "acct_123", mode: "test" });
      await assert.rejects(() => adminRuntime.call("POST admin.payment.driver-test", { body: {} }), /Invalid|invalid|driver/);
      const refund = await (await app.payment()).createRefund({ chargeId: "charge_admin", amount: { amount: 400, currency: "USD" }, idempotencyKey: "admin-request", actor: "admin_1" });
      assert.equal(refund.status, "pending");
      assert.equal((await db.prepare("select actor from payment_operation where kind='refund' and idempotency_key=?").bind("admin-request").first<{ actor: string }>())?.actor, "admin_1");
      const refunds = await adminRuntime.call("GET admin.payment.refund-list");
      assert.equal(refunds.result.type, "json");
      if (refunds.result.type === "json") assert.equal((refunds.result.data as { items: Array<{ provider_refund_id: string }> }).items[0]?.provider_refund_id, "re_admin");
      const operations = await adminRuntime.call("GET admin.payment.operation-list");
      assert.equal(operations.result.type, "json");
      if (operations.result.type === "json") {
        const operation = (operations.result.data as { items: Array<{ provider_idempotency_key: string; retry_until: string; account: string; mode: string }> }).items[0];
        assert.match(operation!.provider_idempotency_key, /^sitenera-refund-/);
        assert.ok(Number.isFinite(Date.parse(operation!.retry_until)));
        assert.deepEqual([operation!.account, operation!.mode], ["acct_123", "test"]);
      }
      await db.prepare("update payment_checkout set amount=? where id=?").bind(Number.MAX_SAFE_INTEGER, "co_admin").run();
      await db.prepare("update payment_charge set amount=? where id=?").bind(Number.MAX_SAFE_INTEGER, "charge_admin").run();
      const stringAmountsDatabase = { ...db, async batch(statements: Parameters<typeof db.batch>[0]) {
        const results = await db.batch(statements);
        return results.map((result) => ({ ...result, ...(result.results ? { results: result.results.map((raw) => {
          if (!raw || typeof raw !== "object") return raw;
          const row = { ...raw as Record<string, unknown> };
          for (const column of ["amount", "refunded_amount", "refund_reserved"]) if (typeof row[column] === "number") row[column] = String(row[column]);
          return row;
        }) } : {}) }));
      } };
      const pgStyleApp = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://site.test"] }, database: stringAmountsDatabase,
        capabilities: defineCapabilities([defineCapability("config", () => config), defineCapability("queue", () => background.queue), defineCapability("payment", (app) => createPayment(app, appPayment))]) });
      const pgStyleRuntime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware: middlewares,
        scopes: defineRouteScopeMiddlewares(middlewares, { admin: ["test-admin"] }) }), pgStyleApp);
      for (const [route, expected] of [["GET admin.payment.checkout-list", Number.MAX_SAFE_INTEGER], ["GET admin.payment.charge-list", Number.MAX_SAFE_INTEGER], ["GET admin.payment.refund-list", 400]] as const) {
        const page = await pgStyleRuntime.call(route);
        assert.equal(page.result.type, "json");
        if (page.result.type === "json") assert.equal((page.result.data as { items: Array<{ amount: number }> }).items[0]?.amount, expected);
      }
      const pgCheckouts = await pgStyleRuntime.call("GET admin.payment.checkout-list");
      if (pgCheckouts.result.type === "json") assert.equal((pgCheckouts.result.data as { items: Array<{ amount: number }> }).items[0]?.amount, Number.MAX_SAFE_INTEGER);
      const pgCharges = await pgStyleRuntime.call("GET admin.payment.charge-list");
      if (pgCharges.result.type === "json") {
        const charge = (pgCharges.result.data as { items: Array<{ refunded_amount: number; refund_reserved: number }> }).items[0];
        assert.deepEqual([charge?.refunded_amount, charge?.refund_reserved], [0, 400]);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
