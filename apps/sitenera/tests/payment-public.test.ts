import { retryOtherDriverOperations } from "@service/common/payment/reconciliation.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { reconcileStripeSubscription } from "@service/common/payment/drivers/stripe-subscription.ts";
import { parseStripeCheckoutSettings, parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { appCapabilities } from "@service/app/capabilities.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { defineCapabilities, defineCapability } from "@service/common/capability/index.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { issueAccess, openSession } from "@service/common/auth/issue.ts";
import { memberRealm } from "@service/features/member/realm.ts";
import { guestRealm } from "@service/features/guest/realm.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createPayment } from "@service/common/payment/capability.ts";
import { stripeCapabilities } from "@service/common/payment/driver-capabilities.ts";
import { recordSubscriptionObservation } from "@service/common/payment/subscription.ts";
import { definePaymentDriver, definePaymentRegistry, type PaymentDriver } from "@service/common/payment/registry.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { defineRouteMiddlewares, defineRouteScopeMiddlewares } from "@service/common/route/middleware.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("creates business-owned payments and restricts checkout status to the owning session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-public-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const oldFetch = globalThis.fetch;
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const cache = await openCache({ CACHE_DIR: join(dir, "cache") });
    const config = createConfigService({ database: db, cache });
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const background = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return background.event; if (name === "queue") return background.queue; if (name === "database") return db; if (name === "config") return config; throw new Error(`Unknown ${name}`); },
    } });
    let driverLoads = 0;
    let driverInstances = 0;
    const registry = definePaymentRegistry({
      drivers: [definePaymentDriver({ key: "stripe", idempotencyWindowMs: stripeIdempotencyWindowMs, checkoutReplaySafety: "idempotent", refundReplaySafety: "idempotent", cancellationReplaySafety: "idempotent", parseCheckoutSettings: parseStripeCheckoutSettings, parseSourceSettings: parseStripeSourceSettings, reconcileSubscription: reconcileStripeSubscription, capabilities: stripeCapabilities, async load() {
        driverLoads += 1;
        const { createStripeDriver } = await import("@service/common/payment/drivers/stripe.ts");
        return (input) => { driverInstances += 1; return createStripeDriver(input); };
      } })],
    });
    const app = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://site.test"] }, database: db,
      capabilities: defineCapabilities([
        defineCapability("config", () => config), defineCapability("queue", () => background.queue),
        defineCapability("payment", (context) => createPayment(context, registry)),
      ]),
    });
    const middlewares = defineRouteMiddlewares({ "test-auth": async (ctx, next) => {
      const id = ctx.headers.get("x-test-account");
      if (!id) return ctx.empty(401);
      ctx.state.auth = { audience: ctx.mate.audience, sessionId: `session-${id}`, accountId: id, expiresAt: "2099-01-01T00:00:00.000Z", user: { id, account: null, name: null, email: null, status: "active" }, variables: {} };
      return next();
    } });
    const runtime = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware: middlewares,
      scopes: defineRouteScopeMiddlewares(middlewares, { member: ["test-auth"], guest: ["test-auth"] }) }), app);
    assert.equal(driverLoads, 0);
    assert.equal(driverInstances, 0);
    let providerCalls = 0;
    let failCheckoutOnce = false;
    const providerCheckoutKeys: string[] = [];
    const refundKeys: string[] = [];
    globalThis.fetch = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (["price_metered", "price_transformed", "price_custom", "price_licensed"].some((id) => path.endsWith(`/prices/${id}`))) {
        const id = path.split("/").at(-1);
        return Response.json({ id, livemode: false, active: true, type: "recurring", billing_scheme: "per_unit", unit_amount: 1000, currency: "usd",
          transform_quantity: id === "price_transformed" ? { divide_by: 100, round: "up" } : null,
          custom_unit_amount: id === "price_custom" ? { minimum: 1000 } : null,
          recurring: { interval: "month", interval_count: 1, usage_type: id === "price_metered" ? "metered" : "licensed" } });
      }
      if (path.endsWith("/prices/price_1") || path.endsWith("/prices/price_wrong")) return Response.json({ id: path.split("/").at(-1), livemode: false, active: true, type: "one_time", billing_scheme: "per_unit", transform_quantity: null, custom_unit_amount: null, unit_amount: path.endsWith("price_wrong") ? 999 : 1000, currency: "usd" });
      if (path.endsWith("/refunds")) {
        const params = options?.body as URLSearchParams;
        refundKeys.push(new Headers(options?.headers).get("idempotency-key")!);
        return Response.json({ id: "re_limited", charge: params.get("charge"), amount: Number(params.get("amount")), currency: "usd", status: "succeeded" });
      }
      if (path.endsWith("/checkout/sessions")) {
        providerCalls += 1;
        providerCheckoutKeys.push(new Headers(options?.headers).get("idempotency-key")!);
        if (failCheckoutOnce) { failCheckoutOnce = false; throw new Error("response lost"); }
        const params = options?.body as URLSearchParams;
        assert.equal(params.get("line_items[0][price_data][unit_amount]"), "1000");
        const successUrl = new URL(params.get("success_url")!);
        assert.equal(successUrl.origin + successUrl.pathname, "https://site.test/payment/success");
        assert.equal(successUrl.searchParams.get("payment_checkout"), params.get("client_reference_id"));
        const cancelUrl = new URL(params.get("cancel_url")!);
        assert.equal(cancelUrl.origin + cancelUrl.pathname, "https://site.test/payment/cancel");
        assert.equal(cancelUrl.searchParams.get("payment_checkout"), params.get("client_reference_id"));
        return Response.json({ id: `cs_${params.get("client_reference_id")}`, url: "https://checkout.stripe.com/pay/session", livemode: false, status: "open", mode: "payment", currency: "usd", amount_total: 1000, client_reference_id: params.get("client_reference_id"), metadata: { checkout_id: params.get("client_reference_id") }, success_url: params.get("success_url"), cancel_url: params.get("cancel_url") });
      }
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    const request = { driver: "stripe", subject: { kind: "member", id: "member1" }, reference: { kind: "ticket", id: "member1" }, purchase: { kind: "one_time" as const, amount: { amount: 1000, currency: "USD" }, description: "Ticket" }, idempotencyKey: "same-key", returnUrl: "https://site.test/payment/success", cancelUrl: "https://site.test/payment/cancel" };
    await assert.rejects(() => runtime.call("POST member.payment.checkout", { body: {} }), /Not found/);
    const data = await (await app.payment()).createCheckout(request);
    assert.equal(data.status, "open");
    assert.equal((await (await app.payment()).createCheckout(request)).id, data.id);
    assert.equal(providerCalls, 1);
    assert.equal(driverLoads, 1);
    assert.equal(driverInstances, 1);
    failCheckoutOnce = true;
    const uncertain = await (await app.payment()).createCheckout({ ...request, idempotencyKey: "uncertain" });
    assert.equal(uncertain.status, "unknown");
    const resumed = await (await app.payment()).createCheckout({ ...request, idempotencyKey: "uncertain" });
    assert.equal(resumed.status, "open");
    assert.equal(resumed.id, uncertain.id);
    assert.equal(providerCheckoutKeys.at(-1), providerCheckoutKeys.at(-2));
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,client_action,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_sdk", "stripe", "acct_123", "test", "member", "member1", "ticket", "ref", "{}", 1000, "USD", "open", JSON.stringify({ sdk: "fake-sdk", data: { token: "client-token" } }), 1, new Date().toISOString(), new Date().toISOString()).run();
    const sdkRead = await runtime.call("GET member.payment.checkout-status", { headers: { "x-test-account": "member1" }, query: { checkoutId: "co_sdk" } });
    assert.equal(sdkRead.headers.get("cache-control"), "no-store");
    assert.equal(sdkRead.result.type, "json");
    if (sdkRead.result.type !== "json") throw new Error("Expected checkout response");
    assert.deepEqual((sdkRead.result.data as { clientAction: unknown }).clientAction, { sdk: "fake-sdk", data: { token: "client-token" } });
    const sdkOpen = await runtime.call("POST member.payment.checkout-open", { headers: { "x-test-account": "member1" }, body: { checkoutId: "co_sdk" } });
    assert.equal(sdkOpen.headers.get("cache-control"), "no-store");
    assert.equal(sdkOpen.result.type, "json");
    if (sdkOpen.result.type !== "json") throw new Error("Expected checkout response");
    assert.deepEqual((sdkOpen.result.data as { clientAction: unknown }).clientAction, { sdk: "fake-sdk", data: { token: "client-token" } });
    await assert.rejects(() => runtime.call("GET member.payment.checkout-status", { headers: { "x-test-account": "member2" }, query: { checkoutId: "co_sdk" } }), /Payment checkout is missing/);
    await assert.rejects(() => runtime.call("POST guest.payment.checkout-open", { headers: { "x-test-account": "member1" }, body: { checkoutId: "co_sdk" } }), /Payment checkout is missing/);
    await db.prepare("update payment_checkout set status='expired' where id=?").bind("co_sdk").run();
    const expiredOpen = await runtime.call("POST member.payment.checkout-open", { headers: { "x-test-account": "member1" }, body: { checkoutId: "co_sdk" } });
    assert.equal(expiredOpen.result.type, "json");
    if (expiredOpen.result.type !== "json") throw new Error("Expected checkout response");
    assert.deepEqual(expiredOpen.result.data, { id: "co_sdk", status: "expired" });
    await assert.rejects(() => runtime.call("GET member.payment.checkout-status", { headers: { "x-test-account": "member2" }, query: { checkoutId: data.id } }), /Payment checkout is missing/);
    await assert.rejects(() => runtime.call("POST guest.payment.checkout-open", { headers: { "x-test-account": "member1" }, body: { checkoutId: data.id } }), /Payment checkout is missing/);
    const actual = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://site.test"] }, database: db,
      secrets: { appKey: "0123456789abcdef0123456789abcdef" },
      capabilities: defineCapabilities([
        ...appCapabilities.filter((item) => !["cache", "config", "queue", "payment"].includes(item.name)),
        defineCapability("cache", () => cache), defineCapability("config", () => config), defineCapability("queue", () => background.queue),
        defineCapability("payment", (context) => createPayment(context, registry)),
      ]),
    });
    const now = new Date().toISOString();
    const memberId = crypto.randomUUID();
    const guestId = crypto.randomUUID();
    await db.prepare("insert into member_accounts (id,account,name,password_hash,status,created_at,updated_at) values (?,?,?,?,'active',?,?)")
      .bind(memberId, "member-real", "Member", "hash", now, now).run();
    await db.prepare("insert into guest_accounts (id,created_at,updated_at) values (?,?,?)").bind(guestId, now, now).run();
    const auth = await actual.auth();
    const client = { deviceId: "test-device", deviceName: null, clientType: "web", ipAddress: null, userAgent: null };
    const memberSession = await openSession(auth, memberRealm, db, { accountId: memberId, token: `rt-${crypto.randomUUID()}`, client });
    const guestSession = await openSession(auth, guestRealm, db, { accountId: guestId, token: `rt-${crypto.randomUUID()}`, client });
    const memberAccess = await issueAccess(auth, memberRealm, db, memberSession.sessionId);
    const guestAccess = await issueAccess(auth, guestRealm, db, guestSession.sessionId);
    assert.ok(memberAccess && guestAccess);
    const authenticated = await openServiceRuntime(defineServiceApplication({ modules: appRouteModules, middleware: appMiddlewares, scopes: appScopeMiddlewares }), actual);
    const paymentService = await actual.payment();
    const realCheckout = await paymentService.createCheckout({ ...request, subject: { kind: "member", id: memberId }, reference: { kind: "ticket", id: memberId }, idempotencyKey: "real-member" });
    const realId = realCheckout.id;
    const memberRead = await authenticated.call("GET member.payment.checkout-status", { headers: { authorization: `Bearer ${memberAccess.accessToken}` }, query: { checkoutId: realId } });
    assert.equal(memberRead.result.type === "json" && (memberRead.result.data as { id: string }).id, realId);
    await assert.rejects(() => authenticated.call("GET guest.payment.checkout-status", { headers: { authorization: `Bearer ${guestAccess.accessToken}` }, query: { checkoutId: realId } }), /Payment checkout is missing/);
    await assert.rejects(() => authenticated.call("GET member.payment.checkout-status", { headers: { authorization: `Bearer ${guestAccess.accessToken}` }, query: { checkoutId: realId } }), /Authentication is invalid/);
    const guestCheckout = await paymentService.createCheckout({ ...request, subject: { kind: "guest", id: guestId }, reference: { kind: "ticket", id: guestId }, idempotencyKey: "real-guest" });
    const guestRead = await authenticated.call("GET guest.payment.checkout-status", { headers: { authorization: `Bearer ${guestAccess.accessToken}` }, query: { checkoutId: guestCheckout.id } });
    assert.equal(guestRead.result.type === "json" && (guestRead.result.data as { id: string }).id, guestCheckout.id);
    await assert.rejects(() => authenticated.call("GET member.payment.checkout-status", { headers: { authorization: `Bearer ${memberAccess.accessToken}` }, query: { checkoutId: guestCheckout.id } }), /Payment checkout is missing/);
    const restrictedRegistry = definePaymentRegistry({
      drivers: [definePaymentDriver({ key: "stripe", idempotencyWindowMs: stripeIdempotencyWindowMs, parseCheckoutSettings: parseStripeCheckoutSettings, parseSourceSettings: parseStripeSourceSettings, reconcileSubscription: reconcileStripeSubscription, capabilities: { oneTime: false, recurring: false, adHocAmount: false, trial: false, refund: "none", cancellation: [] },
        async load() { throw new Error("Unsupported operations must not load the driver"); } })],
    });
    const restricted = await createPayment(actual, restrictedRegistry);
    const operationCount = async () => (await db.prepare("select count(*) as count from payment_operation").first<{ count: number }>())?.count;
    const countBeforeUnsupported = await operationCount();
    await assert.rejects(() => restricted.createCheckout({ driver: "stripe", subject: { kind: "member", id: memberId }, reference: { kind: "ticket", id: "x" },
      purchase: { kind: "one_time", amount: { amount: 100, currency: "USD" }, description: "Test" }, idempotencyKey: "unsupported-amount", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel" }), /unsupported: ad hoc/);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("limited_charge", "stripe", "acct_123", "test", realId, "ch_limited", 1000, "USD", 0, "succeeded", 1, now, now).run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("limited_sub", "stripe", "acct_123", "test", realId, "sub_limited", "{}", "active", 0, 1, now, now).run();
    const ownedStatus = await authenticated.call("GET member.payment.checkout-status", { headers: { authorization: `Bearer ${memberAccess.accessToken}` }, query: { checkoutId: realId } });
    assert.equal(ownedStatus.result.type, "json");
    if (ownedStatus.result.type !== "json") throw new Error("Expected status response");
    assert.equal((ownedStatus.result.data as { chargeStatus?: string }).chargeStatus, "succeeded");
    assert.equal((ownedStatus.result.data as { subscriptionStatus?: string }).subscriptionStatus, "active");
    await assert.rejects(() => authenticated.call("GET guest.payment.checkout-status", { headers: { authorization: `Bearer ${guestAccess.accessToken}` }, query: { checkoutId: realId } }), /Payment checkout is missing/);
    await assert.rejects(() => restricted.createRefund({ chargeId: "limited_charge", idempotencyKey: "unsupported-refund" }), /unsupported: refund/);
    await assert.rejects(() => restricted.cancelSubscription({ subscriptionId: "limited_sub", when: "period_end", idempotencyKey: "unsupported-cancel" }), /unsupported: subscription cancellation/);
    const fullOnly = await createPayment(actual, definePaymentRegistry({ drivers: [definePaymentDriver({ key: "stripe", idempotencyWindowMs: stripeIdempotencyWindowMs, parseCheckoutSettings: parseStripeCheckoutSettings, parseSourceSettings: parseStripeSourceSettings, reconcileSubscription: reconcileStripeSubscription, capabilities: { ...stripeCapabilities, refund: "full" },
      load: async () => (await import("@service/common/payment/drivers/stripe.ts")).createStripeDriver })] }));
    await assert.rejects(() => fullOnly.createRefund({ chargeId: "limited_charge", amount: { amount: 100, currency: "USD" }, idempotencyKey: "unsupported-partial" }), /unsupported: partial refund/);
    const trialOffer = { kind: "recurring" as const, amount: { amount: 1000, currency: "USD" }, description: "Trial", interval: "month" as const, trialDays: 7 };
    const noTrial = await createPayment(actual, definePaymentRegistry({ drivers: [definePaymentDriver({ key: "stripe", idempotencyWindowMs: stripeIdempotencyWindowMs, parseCheckoutSettings: parseStripeCheckoutSettings, parseSourceSettings: parseStripeSourceSettings, reconcileSubscription: reconcileStripeSubscription, capabilities: { ...stripeCapabilities, trial: false },
      async load() { throw new Error("Unsupported operations must not load the driver"); } })] }));
    await assert.rejects(() => noTrial.createCheckout({ driver: "stripe", subject: { kind: "member", id: memberId }, reference: { kind: "ticket", id: "x" },
      purchase: trialOffer, idempotencyKey: "unsupported-trial", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel" }), /unsupported: trial/);
    assert.equal(await operationCount(), countBeforeUnsupported);
    const fullInput = { chargeId: "limited_charge", amount: { amount: 1000, currency: "USD" }, idempotencyKey: "full-refund" };
    const fullResult = await fullOnly.createRefund(fullInput);
    assert.equal(fullResult.status, "succeeded");
    assert.equal((await fullOnly.createRefund(fullInput)).id, fullResult.id);
    assert.equal((await restricted.createRefund(fullInput)).id, fullResult.id);
    await assert.rejects(() => restricted.createRefund({ ...fullInput, amount: { amount: 999, currency: "USD" } }), /idempotency key conflict/);
    assert.equal(refundKeys.length, 1);
    await assert.rejects(() => fullOnly.createRefund({ ...fullInput, amount: { amount: 999, currency: "USD" } }), /idempotency key conflict/);
    await assert.rejects(() => fullOnly.createRefund({ ...fullInput, amount: { amount: 1000, currency: "EUR" } }), /idempotency key conflict/);
    await assert.rejects(() => fullOnly.createRefund({ ...fullInput, idempotencyKey: "another-full" }), /unsupported: partial refund/);
    const payment = await actual.payment();
    const directInput = { driver: "stripe", subject: { kind: "member", id: memberId }, reference: { kind: "ticket", id: "direct" },
      purchase: { kind: "one_time" as const, amount: { amount: 1000, currency: "USD" }, description: "Ticket" }, idempotencyKey: "direct-checkout", returnUrl: "https://site.test/payment/success", cancelUrl: "https://site.test/payment/cancel" };
    const originalCheckout = await payment.createCheckout(directInput);
    assert.equal((await restricted.createCheckout(directInput)).id, originalCheckout.id);
    await assert.rejects(() => restricted.createCheckout({ ...directInput, reference: { kind: "ticket", id: "different" } }), /idempotency key conflict/);
    await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,object_id,status,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("limited_cancel_op", "stripe", "acct_123", "test", "cancel", "old-cancel", JSON.stringify(["limited_sub", "period_end", null]), "provider-cancel", "limited_sub", "succeeded", now, now).run();
    assert.equal((await restricted.cancelSubscription({ subscriptionId: "limited_sub", when: "period_end", idempotencyKey: "old-cancel" })).id, "limited_sub");
    await assert.rejects(() => restricted.cancelSubscription({ subscriptionId: "limited_sub", when: "now", idempotencyKey: "old-cancel" }), /idempotency key conflict/);
    assert.deepEqual(await payment.testDriver({ driver: "stripe" }), { accountId: "acct_123", mode: "test" });
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.fake", { visibility: "private", value: { tenant: "fake-account", token: "fake-token", signature: "fake-signature-secret", active: true } });
    let fakeCalls = 0;
    let fakeFail = false;
    const fakeKeys: string[] = [];
    const fakeWebhookCalls: string[] = [];
    const fakeReconciliationTimes: number[] = [];
    const fakeRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ key: "fake", settings: { label: "Fake provider", fields: [
      { key: "tenant", label: "Tenant", type: "text", group: "connection" },
      { key: "active", label: "Active", type: "switch", group: "connection" },
      { key: "token", label: "Token", type: "secret", group: "credentials" },
      { key: "signature", label: "Signature", type: "secret", group: "credentials" },
    ] }, idempotencyWindowMs: stripeIdempotencyWindowMs, checkoutReplaySafety: "idempotent", refundReplaySafety: "idempotent", cancellationReplaySafety: "idempotent", capabilities: { ...stripeCapabilities, recurring: false, trial: false, refund: "none", cancellation: [] },
      async reconcile(_deps, time) { fakeReconciliationTimes.push(time); },
      webhook: {
        async receive(_deps, request) { fakeWebhookCalls.push(`receive:${request.headers.get("x-fake-signature")}:${new TextDecoder().decode(request.body)}`); },
        async process(_deps, webhookId) { fakeWebhookCalls.push(`process:${webhookId}`); },
      },
      parseSourceSettings(value) {
        if (value.tenant !== "fake-account" || value.token !== "fake-token" || value.signature !== "fake-signature-secret") throw new Error("Invalid fake settings");
        return { accountId: "fake-account", mode: "test", apiKey: "fake-token", options: { signature: value.signature } };
      },
      parseCheckoutSettings(value) {
        if (value.tenant !== "fake-account" || value.token !== "fake-token" || value.signature !== "fake-signature-secret") throw new Error("Invalid fake settings");
        return { accountId: "fake-account", mode: "test", apiKey: "fake-token", options: { signature: value.signature }, enabled: value.active === true };
      },
      async load() {
        return (settings) => {
          assert.deepEqual([settings.accountId, settings.mode, settings.apiKey, settings.options?.signature], ["fake-account", "test", "fake-token", "fake-signature-secret"]);
          return {
          async getAccount() { return { id: "fake-account" }; },
          async createCheckout(request) { fakeCalls += 1; fakeKeys.push(request.idempotencyKey); if (fakeFail) { fakeFail = false; throw new Error("response lost"); } return { reference: request.checkoutId, destination: "https://fake.test/checkout" }; },
          normalizeCheckout(response, expected) {
            assert.equal(response.reference, expected.checkoutId);
            return { id: `fake_${expected.checkoutId}`, url: String(response.destination) };
          },
          };
        };
      },
    })] });
    const fakeApp = createAppContext({ platform: { deployment: "standalone", mode: "test" }, configuration: { allowedOrigins: ["https://site.test"] }, database: db,
      capabilities: defineCapabilities([defineCapability("config", () => config), defineCapability("queue", () => background.queue),
        defineCapability("payment", (context) => createPayment(context, fakeRegistry))]) });
    const fakePayment = await fakeApp.payment();
    assert.deepEqual((await fakePayment.listMethods()).map((item) => item.key), ["fake"]);
    await fakePayment.reconcileDrivers(12345);
    assert.deepEqual(fakeReconciliationTimes, [12345]);
    const failingRegistry = definePaymentRegistry({ drivers: [fakeRegistry.drivers[0]!, definePaymentDriver({ ...fakeRegistry.drivers[0]!, key: "other",
      async reconcile() { throw new Error("private provider detail"); } })] });
    const failingPayment = await createPayment(actual, failingRegistry);
    await assert.rejects(() => failingPayment.reconcileDrivers(12346), /^Error: Payment driver reconciliation failed$/);
    assert.deepEqual(fakeReconciliationTimes, [12345, 12346]);
    const limitedRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!,
      async reconcile() { throw new Error("Too many subrequests: private provider detail"); } })] });
    await assert.rejects(async () => (await createPayment(actual, limitedRegistry)).reconcileDrivers(12347), /^Error: Payment reconciliation exceeded resource limits$/);
    assert.deepEqual(await fakePayment.testDriver({ driver: "fake" }), { accountId: "fake-account", mode: "test" });
    const [fakeSettings] = await fakePayment.describeDrivers();
    assert.equal(fakeSettings?.label, "Fake provider");
    assert.deepEqual(fakeSettings?.secretsSet, ["token", "signature"]);
    assert.equal(JSON.stringify(fakeSettings).includes("fake-token"), false);
    assert.equal(JSON.stringify(fakeSettings).includes("fake-signature-secret"), false);
    await fakePayment.updateDriverSettings({ driver: "fake", actor: "admin", version: fakeSettings!.version, values: { tenant: "fake-account", active: true, token: "" } });
    assert.equal(((await config.get("payment.driver.fake"))?.value as { token: string }).token, "fake-token");
    await assert.rejects(() => fakePayment.updateDriverSettings({ driver: "fake", actor: "admin", version: fakeSettings!.version, values: { token: "replacement" } }), /Config version is stale/);
    const updatedFakeSettings = (await fakePayment.describeDrivers())[0]!;
    await fakePayment.updateDriverSettings({ driver: "fake", actor: "admin", version: updatedFakeSettings.version, values: { token: null } });
    assert.deepEqual((await fakePayment.describeDrivers())[0]?.secretsSet, ["signature"]);
    const clearedFakeSettings = (await fakePayment.describeDrivers())[0]!;
    await fakePayment.updateDriverSettings({ driver: "fake", actor: "admin", version: clearedFakeSettings.version, values: { token: "fake-token" } });
    await fakePayment.receiveWebhook({ driver: "fake", body: new TextEncoder().encode("fake-event"), headers: new Headers({ "x-fake-signature": "verified-by-driver" }) });
    await db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)")
      .bind("fake-webhook", "fake", "fake-account", "test", "remote-event", "paid", "received", "{}", now, now).run();
    await fakePayment.processWebhook("fake-webhook");
    assert.deepEqual(fakeWebhookCalls, ["receive:verified-by-driver:fake-event", "process:fake-webhook"]);
    await assert.rejects(() => fakePayment.receiveWebhook({ driver: "stripe", body: new Uint8Array(), headers: new Headers() }), /unsupported/);
    await assert.rejects(() => fakePayment.testDriver({ driver: "missing" }), /not configured|unsupported/);
    const fakeInput = { ...directInput, driver: "fake", purchase: { kind: "one_time" as const, amount: { amount: 700, currency: "USD" }, description: "Fake" }, idempotencyKey: "fake-operation" };
    for (const missing of ["getAccount", "createCheckout", "normalizeCheckout"] as const) {
      const malformed = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!, async load() {
        const factory = await fakeRegistry.drivers[0]!.load();
        return (args) => ({ ...factory(args), [missing]: undefined }) as unknown as PaymentDriver;
      } })] });
      const paymentWithMissingMethod = await createPayment(actual, malformed);
      const key = `missing-${missing}`;
      await assert.rejects(() => paymentWithMissingMethod.createCheckout({ ...fakeInput, idempotencyKey: key }), /checkout implementation is missing/);
      assert.equal((await db.prepare("select count(*) as count from payment_operation where idempotency_key=?").bind(key).first<{ count: number }>())?.count, 0);
    }
    const fakeCheckout = await fakePayment.createCheckout(fakeInput);
    assert.equal(fakeCheckout.status, "open");
    const savedFake = await db.prepare("select purchase_snapshot from payment_checkout where id=?").bind(fakeCheckout.id).first<{ purchase_snapshot: string }>();
    assert.ok(savedFake && !savedFake.purchase_snapshot.includes("fake-signature-secret"));
    assert.equal(fakeCheckout.url, "https://fake.test/checkout");
    assert.equal((await fakePayment.createCheckout(fakeInput)).id, fakeCheckout.id);
    assert.equal(fakeCalls, 1);
    fakeFail = true;
    const interrupted = await fakePayment.createCheckout({ ...fakeInput, idempotencyKey: "fake-interrupted" });
    assert.equal(interrupted.status, "unknown");
    await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", interrupted.id).run();
    await retryOtherDriverOperations({ database: db, payment: fakePayment });
    assert.equal((await fakePayment.getCheckout(interrupted.id))?.status, "open");
    assert.equal(fakeKeys.at(-1), fakeKeys.at(-2));
    fakeFail = true;
    const expired = await fakePayment.createCheckout({ ...fakeInput, idempotencyKey: "fake-expired" });
    await db.prepare("update payment_operation set updated_at=?,retry_until=? where object_id=?").bind("2020-01-01T00:00:00.000Z", "2020-01-01T00:00:01.000Z", expired.id).run();
    const callsBeforeExpired = fakeCalls;
    await retryOtherDriverOperations({ database: db, payment: fakePayment });
    assert.equal(fakeCalls, callsBeforeExpired);
    assert.match((await db.prepare("select error from payment_operation where object_id=?").bind(expired.id).first<{ error: string }>())?.error ?? "", /manual reconciliation/);
    await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("fake_charge", "fake", "fake-account", "test", fakeCheckout.id, "fake_provider_charge", 700, "USD", 0, "succeeded", 1, now, now).run();
    for (const request of [
      { chargeId: "fake_charge", idempotencyKey: ["refund-key"] },
      { chargeId: ["fake_charge"], idempotencyKey: "refund-key" },
      { chargeId: "fake_charge", idempotencyKey: "refund-key", actor: ["admin"] },
      { chargeId: "fake_charge", idempotencyKey: "refund-key", amount: null },
    ]) await assert.rejects(() => fakePayment.createRefund(request as unknown as Parameters<typeof fakePayment.createRefund>[0]), TypeError);
    await assert.rejects(() => fakePayment.createRefund({ chargeId: "fake_charge", idempotencyKey: "not-supported" }), /unsupported: refund/);
    const incompleteRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!, capabilities: { ...fakeRegistry.drivers[0]!.capabilities, refund: "partial" } })] });
    const incompletePayment = await createPayment(actual, incompleteRegistry);
    await assert.rejects(() => incompletePayment.createRefund({ chargeId: "fake_charge", idempotencyKey: "missing-refund" }), /refund implementation is missing/);
    assert.equal((await db.prepare("select refund_reserved from payment_charge where id=?").bind("fake_charge").first<{ refund_reserved: number }>())?.refund_reserved, 0);
    assert.equal((await db.prepare("select count(*) as count from payment_operation where idempotency_key=?").bind("missing-refund").first<{ count: number }>())?.count, 0);
    let fakeRefundFails = true;
    const fakeRefundKeys: string[] = [];
    const refundableRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!,
      capabilities: { ...fakeRegistry.drivers[0]!.capabilities, refund: "partial" },
      async load() {
        const factory = await fakeRegistry.drivers[0]!.load();
        return (args) => ({ ...factory(args),
          async createRefund(request) { fakeRefundKeys.push(request.idempotencyKey); if (fakeRefundFails) { fakeRefundFails = false; throw new Error("response lost"); } return { id: "refund-provider", amount: request.amount, charge: request.chargeId }; },
          normalizeRefund(response, expected) { assert.equal(response.charge, expected.chargeId); assert.equal(response.amount, expected.amount); return { id: String(response.id), status: "succeeded" as const }; },
        });
      },
    })] });
    const refundablePayment = await createPayment(actual, refundableRegistry);
    const uncertainRefund = await refundablePayment.createRefund({ chargeId: "fake_charge", amount: { amount: 100, currency: "USD" }, idempotencyKey: "fake-refund-retry" });
    assert.equal(uncertainRefund.status, "unknown");
    await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", uncertainRefund.id).run();
    await retryOtherDriverOperations({ database: db, payment: refundablePayment });
    assert.equal((await refundablePayment.getRefund(uncertainRefund.id))?.status, "succeeded");
    assert.equal(fakeRefundKeys.length, 2);
    assert.equal(fakeRefundKeys[0], fakeRefundKeys[1]);

    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("fake_sub_checkout", "fake", "fake-account", "test", "member", memberId, "membership", "m", JSON.stringify(trialOffer), 1000, "USD", "completed", 1, now, now).run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("fake_sub", "fake", "fake-account", "test", "fake_sub_checkout", "provider_sub", JSON.stringify(trialOffer), "active", 0, 1, now, now).run();
    for (const request of [
      { subscriptionId: "fake_sub", when: "now", idempotencyKey: ["cancel-key"] },
      { subscriptionId: ["fake_sub"], when: "now", idempotencyKey: "cancel-key" },
      { subscriptionId: "fake_sub", when: "now", idempotencyKey: "cancel-key", actor: ["admin"] },
    ]) await assert.rejects(() => fakePayment.cancelSubscription(request as unknown as Parameters<typeof fakePayment.cancelSubscription>[0]), TypeError);
    const incompleteSubscriptionRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!,
      capabilities: { ...fakeRegistry.drivers[0]!.capabilities, cancellation: ["now"] },
      async reconcileSubscription() { throw new Error("unexpected reconciliation"); },
    })] });
    const incompleteSubscription = await createPayment(actual, incompleteSubscriptionRegistry);
    await assert.rejects(() => incompleteSubscription.cancelSubscription({ subscriptionId: "fake_sub", when: "now", idempotencyKey: "missing-cancel" }), /subscription implementation is missing/);
    assert.equal((await db.prepare("select count(*) as count from payment_operation where idempotency_key=?").bind("missing-cancel").first<{ count: number }>())?.count, 0);
    let fakeCanceled = false;
    const fakeCancelKeys: string[] = [];
    let fakeReconciles = 0;
    const fakeSubscriptionRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!,
      capabilities: { ...fakeRegistry.drivers[0]!.capabilities, recurring: true, cancellation: ["now"] },
      async reconcileSubscription(deps, request) {
        fakeReconciles += 1;
        assert.equal(request.providerSubscriptionId, "provider_sub");
        const row = await db.prepare("select version from payment_subscription where id=?").bind("fake_sub").first<{ version: number }>();
        assert.ok(row);
        return recordSubscriptionObservation(deps, { driver: "fake", account: "fake-account", mode: "test", providerSubscriptionId: "provider_sub", checkoutId: "fake_sub_checkout",
          expectedVersion: row.version, status: fakeCanceled ? "canceled" : "active", cancelAtPeriodEnd: false, trialEnd: null, currentPeriodEnd: null });
      },
      async load() {
        const baseFactory = await fakeRegistry.drivers[0]!.load();
        return (args) => ({ ...baseFactory(args), async getSubscription() { return {}; }, async cancelSubscription(request) { fakeCancelKeys.push(request.idempotencyKey); if (fakeCancelKeys.length === 1) throw new Error("response lost"); fakeCanceled = true; return {}; } });
      },
    })] });
    const fakeSubscriptionPayment = await createPayment(actual, fakeSubscriptionRegistry);
    await assert.rejects(() => fakeSubscriptionPayment.cancelSubscription({ subscriptionId: "fake_sub", when: "now", idempotencyKey: "fake-sub-cancel" }), /outcome is unknown/);
    await db.prepare("update payment_operation set updated_at=? where kind='cancel' and object_id=?").bind("2020-01-01T00:00:00.000Z", "fake_sub").run();
    await retryOtherDriverOperations({ database: db, payment: fakeSubscriptionPayment });
    assert.equal((await fakeSubscriptionPayment.getSubscription("fake_sub"))?.status, "canceled");
    assert.equal(fakeReconciles, 3);
    assert.equal(fakeCancelKeys.length, 2);
    assert.equal(fakeCancelKeys[0], fakeCancelKeys[1]);
    const fakeRestrictedRegistry = definePaymentRegistry({ drivers: [definePaymentDriver({ ...fakeRegistry.drivers[0]!,
      capabilities: { ...fakeRegistry.drivers[0]!.capabilities, oneTime: false } })] });
    const fakeRestricted = await createPayment(actual, fakeRestrictedRegistry);
    assert.equal((await fakeRestricted.createCheckout(fakeInput)).id, fakeCheckout.id);
    await assert.rejects(() => fakeRestricted.createCheckout({ ...fakeInput, purchase: { ...fakeInput.purchase, description: "Different" } }), /idempotency key conflict/);
    await assert.rejects(() => fakeRestricted.createCheckout({ ...fakeInput, idempotencyKey: "fake-new" }), /unsupported: ad hoc/);
    fakeFail = true;
    const unconfigured = await fakePayment.createCheckout({ ...fakeInput, idempotencyKey: "fake-config-changed" });
    assert.equal(unconfigured.status, "unknown");
    await db.prepare("update payment_operation set updated_at=? where object_id=?").bind("2020-01-01T00:00:00.000Z", unconfigured.id).run();
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await config.set("payment.driver.fake", { visibility: "private", value: { tenant: "fake-account", active: true } });
    const callsBeforeChangedConfig = fakeCalls;
    await retryOtherDriverOperations({ database: db, payment: fakePayment });
    assert.equal(fakeCalls, callsBeforeChangedConfig);
    assert.equal((await db.prepare("select error from payment_operation where object_id=?").bind(unconfigured.id).first<{ error: string }>())?.error, "Payment operation reconciliation failed");
    assert.deepEqual(await fakePayment.listMethods(), []);
  } finally {
    globalThis.fetch = oldFetch;
    await transport.close?.();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
