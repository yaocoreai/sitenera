import { exerciseCheckoutRetry } from "./integration/sql-site-checkout.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { parseStripeCheckoutSettings } from "@service/common/payment/drivers/stripe-config.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCheckoutService, reconcileStripeCheckout, type CheckoutDriver } from "@service/common/payment/checkout.ts";
import type { Queue } from "@service/common/queue/model/contracts.ts";
import { createStripeDriver, normalizeStripeCheckout } from "@service/common/payment/drivers/stripe.ts";
import { retryPaymentCheckouts } from "@service/common/payment/reconciliation.ts";
import { type Payment } from "@service/common/payment/contracts.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

describe("payment checkout intent", () => {
  it("accepts a business-owned recurring purchase and retries with the original payment intent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "payment-business-subscription-"));
    const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
      await exerciseCheckoutRetry(db, config, "member", "member_1");
    } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("snapshots caller inputs before waiting for driver configuration", async () => {
    const dir = await mkdtemp(join(tmpdir(), "payment-input-snapshot-"));
    const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
      await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
      let release!: () => void;
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => { entered = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const guardedConfig = { ...config, async get(key: string) { entered(); await gate; return config.get(key); } };
      const service = createCheckoutService({ database: db, config: guardedConfig, allowedOrigins: ["https://site.test"], retryWindowMs: () => stripeIdempotencyWindowMs,
        parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), resolveDriver: async () => ({
          async getAccount() { return { id: "acct_123" }; },
          async createCheckout(request) { assert.ok("amount" in request.price); assert.equal(request.price.amount.amount, 1200); return { id: "co_provider", url: "https://checkout.example/pay" }; },
          normalizeCheckout(result) { return { id: String(result.id), url: String(result.url) }; },
        }) });
      const request = { driver: "stripe", subject: { kind: "member", id: "m1" }, reference: { kind: "order", id: "o1" },
        purchase: { kind: "one_time" as const, amount: { amount: 1200, currency: "USD" }, description: "Order" }, idempotencyKey: "snapshot", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel" };
      const pending = service.createCheckout(request);
      await waiting;
      request.purchase.amount.amount = 1;
      request.reference.id = "changed";
      release();
      const checkout = await pending;
      assert.equal(checkout.status, "open");
      assert.equal(checkout.reference.id, "o1");
      assert.equal((await db.prepare("select amount from payment_checkout where id=?").bind(checkout.id).first<{ amount: number }>())?.amount, 1200);
    } finally { db.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("ignores obsolete tax settings while preserving subscription retry identity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "subscription-tax-"));
    const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
      const settings = { enabled: true, subscriptionAutomaticTax: true, mode: "test", accountId: "acct_123", apiKey: "rk_test_example", webhookSecret: "whsec_test" };
      await config.set("payment.driver.stripe", { visibility: "private", value: settings });
      const requests: Array<{ fixedCurrency: unknown; idempotencyKey: string }> = [];
      const driver: CheckoutDriver = { normalizeCheckout: normalizeStripeCheckout, async getAccount() { return { id: "acct_123" }; }, async createCheckout(request) {
        requests.push({ fixedCurrency: request.fixedCurrency, idempotencyKey: request.idempotencyKey });
        if (requests.length === 1) throw new Error("network timeout");
        return { id: "cs_tax", url: "https://checkout.stripe.com/pay/test", livemode: false, status: "open", mode: "subscription", currency: "usd", amount_total: 1000,
          client_reference_id: request.checkoutId, metadata: { checkout_id: request.checkoutId }, success_url: request.successUrl, cancel_url: request.cancelUrl, automatic_tax: { enabled: false } };
      } };
      const service = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => stripeIdempotencyWindowMs,
        parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), resolveDriver: async () => driver });
      const input: Parameters<Payment["createCheckout"]>[0] = { driver: "stripe", subject: { kind: "member", id: "member_1" }, reference: { kind: "membership", id: "member_1" },
        purchase: { kind: "recurring", amount: { amount: 1000, currency: "USD" }, description: "Subscription", interval: "month" }, idempotencyKey: "tax-retry", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel" };
      const first = await service.createCheckout(input);
      assert.equal(first.status, "unknown");
      await config.set("payment.driver.stripe", { visibility: "private", value: { ...settings, subscriptionAutomaticTax: false } });
      const second = await service.createCheckout(input);
      assert.equal(second.status, "open");
      assert.deepEqual(requests.map((request) => request.fixedCurrency), ["USD", "USD"]);
      assert.equal(requests[0]?.idempotencyKey, requests[1]?.idempotencyKey);
      assert.equal(JSON.parse((await db.prepare("select purchase_snapshot from payment_checkout where id=?").bind(first.id).first<{ purchase_snapshot: string }>())!.purchase_snapshot).automaticTax, undefined);
    } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
  });
  it("does not reopen a checkout completed before the create response arrives", async () => {
    const dir = await mkdtemp(join(tmpdir(), "payment-checkout-race-"));
    const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
      await config.set("payment.driver.stripe", { visibility: "private", value: { enabled: true, accountId: "acct_123", mode: "test", apiKey: "sk_test_secret", webhookSecret: "whsec_test" } });
      let calls = 0;
      let loseResponse = false;
      let openRace = false;
      const service = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => stripeIdempotencyWindowMs,
        parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), resolveDriver: async () => ({
          normalizeCheckout: normalizeStripeCheckout,
          async getAccount() { return { id: "acct_123" }; },
          async createCheckout(request) {
            calls += 1;
            const session = { id: openRace ? "cs_openrace" : loseResponse ? "cs_race_lost" : "cs_race", livemode: false, status: "open", mode: "payment", currency: "usd", amount_total: 1200,
              client_reference_id: request.checkoutId, metadata: { checkout_id: request.checkoutId }, success_url: request.successUrl, cancel_url: request.cancelUrl,
              url: "https://checkout.stripe.com/pay/test" };
            await assert.rejects(() => reconcileStripeCheckout({ database: db, queue: {} as Queue }, { account: "acct_123", mode: "test", providerCheckoutId: session.id,
              reader: { async getCheckout() { return { ...session, status: "complete", amount_total: 1199 }; }, async getSubscription() { throw new Error("unexpected subscription"); } } }), /amount or currency mismatch/);
            assert.equal((await db.prepare("select status from payment_operation where object_id=?").bind(request.checkoutId).first<{ status: string }>())?.status, "pending");
            await assert.rejects(() => reconcileStripeCheckout({ database: db, queue: {} as Queue }, { account: "acct_123", mode: "test", providerCheckoutId: session.id,
              reader: { async getCheckout() { return { ...session, status: "complete", success_url: "https://other.test/" }; }, async getSubscription() { throw new Error("unexpected subscription"); } } }), /return URL mismatch/);
            assert.equal((await db.prepare("select status from payment_operation where object_id=?").bind(request.checkoutId).first<{ status: string }>())?.status, "pending");
            if (openRace) {
              for (const url of [null, "javascript:alert(1)", "https://user:password@checkout.stripe.com/"]) {
                await assert.rejects(() => reconcileStripeCheckout({ database: db, queue: {} as Queue }, { account: "acct_123", mode: "test", providerCheckoutId: session.id,
                  reader: { async getCheckout() { return { ...session, url }; }, async getSubscription() { throw new Error("unexpected subscription"); } } }), /checkout URL/);
              }
            }
            await reconcileStripeCheckout({ database: db, queue: {} as Queue }, { account: "acct_123", mode: "test", providerCheckoutId: session.id,
              reader: { async getCheckout() { return { ...session, status: openRace ? "open" : "complete" }; }, async getSubscription() { throw new Error("unexpected subscription"); } } });
            if (openRace) {
              const version = (await db.prepare("select version from payment_checkout where id=?").bind(request.checkoutId).first<{ version: number }>())?.version;
              await reconcileStripeCheckout({ database: db, queue: {} as Queue }, { account: "acct_123", mode: "test", providerCheckoutId: session.id,
                reader: { async getCheckout() { return session; }, async getSubscription() { throw new Error("unexpected subscription"); } } });
              assert.equal((await db.prepare("select version from payment_checkout where id=?").bind(request.checkoutId).first<{ version: number }>())?.version, version);
            }
            if (loseResponse) throw new Error("response lost after webhook");
            return session;
          },
        }) });
      const input: Parameters<Payment["createCheckout"]>[0] = { driver: "stripe", subject: { kind: "member", id: "m1" }, reference: { kind: "order", id: "o1" },
        purchase: { kind: "one_time", amount: { amount: 1200, currency: "USD" }, description: "Order" }, idempotencyKey: "race",
        returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel" };
      const result = await service.createCheckout(input);
      assert.equal(result.status, "completed");
      assert.equal(result.url, undefined);
      assert.equal((await service.createCheckout(input)).id, result.id);
      assert.equal(calls, 1);
      assert.deepEqual(await db.prepare("select status,provider_checkout_id,url from payment_checkout where id=?").bind(result.id).first(),
        { status: "completed", provider_checkout_id: "cs_race", url: null });
      assert.equal((await db.prepare("select status from payment_operation where object_id=?").bind(result.id).first<{ status: string }>())?.status, "succeeded");
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind(result.id).first(), null);
      loseResponse = true;
      const lost = await service.createCheckout({ ...input, idempotencyKey: "race-lost" });
      assert.equal(lost.status, "completed");
      assert.deepEqual(await db.prepare("select status,error from payment_operation where object_id=?").bind(lost.id).first(), { status: "succeeded", error: null });
      await retryPaymentCheckouts({ database: db, config }, Date.now() + 60 * 60 * 1000);
      assert.equal((await db.prepare("select status from payment_operation where object_id=?").bind(lost.id).first<{ status: string }>())?.status, "succeeded");
      assert.equal(calls, 2);
      openRace = true;
      const recoveredOpen = await service.createCheckout({ ...input, idempotencyKey: "race-open" });
      assert.equal(recoveredOpen.status, "open");
      assert.equal(recoveredOpen.url, "https://checkout.stripe.com/pay/test");
      assert.equal((await service.createCheckout({ ...input, idempotencyKey: "race-open" })).url, recoveredOpen.url);
      assert.equal(calls, 3);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("persists an aborted Stripe request as unknown and retries with the same provider key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "payment-timeout-"));
    const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
      await config.set("payment.driver.stripe", { value: { enabled: true, postPaymentInvoice: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      const keys: string[] = [];
      const submittedLines: string[] = [];
      const mockFetch: typeof fetch = async (url, options) => {
        if (new URL(String(url)).pathname.endsWith("/account")) return Response.json({ id: "acct_123" });
        const body = options?.body as URLSearchParams;
        const checkoutId = body.get("client_reference_id");
        const intent = await db.prepare("select id from payment_checkout where id=?").bind(checkoutId).first();
        assert.ok(intent);
        keys.push(new Headers(options?.headers).get("idempotency-key")!);
        submittedLines.push(`${body.get("line_items[0][price_data][product_data][name]")}:${body.get("line_items[0][price_data][unit_amount]")}:${body.get("line_items[1][price_data][unit_amount]")}:${body.get("invoice_creation[enabled]")}:${body.get("invoice_creation[invoice_data][custom_fields][0][value]")}`);
        if (keys.length === 1) return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("request aborted")), { once: true }));
        return Response.json({ id: `cs_${checkoutId}`, url: "https://checkout.stripe.com/pay/test", livemode: false, status: "open", mode: "payment", currency: "usd", amount_total: 1200, client_reference_id: checkoutId, metadata: { checkout_id: checkoutId }, success_url: body.get("success_url"), cancel_url: body.get("cancel_url") });
      };
      const driver = createStripeDriver({ apiKey: "sk_test_secret", timeoutMs: 20, fetch: mockFetch });
      const service = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), allowedOrigins: ["https://site.test"], resolveDriver: async () => driver });
      const input: Parameters<Payment["createCheckout"]>[0] = {
        driver: "stripe", subject: { kind: "member", id: "member_1" }, reference: { kind: "order", id: "order_1" },
        purchase: { kind: "one_time", amount: { amount: 1200, currency: "USD" }, description: "Order", lineItems: [{ name: "Product", unitAmount: 1100, quantity: 1 }, { name: "Shipping", unitAmount: 100, quantity: 1 }] },
        idempotencyKey: "timeout", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel",
      };
      const unknown = await service.createCheckout(input);
      assert.equal(unknown.status, "unknown");
      const operation = await db.prepare("select status,provider_idempotency_key from payment_operation where object_id=?").bind(unknown.id).first<{ status: string; provider_idempotency_key: string }>();
      assert.equal(operation?.status, "unknown");
      assert.equal(operation?.provider_idempotency_key, keys[0]);
      await config.set("payment.driver.stripe", { value: { enabled: true, postPaymentInvoice: false, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      const originalFetch = globalThis.fetch;
      try { globalThis.fetch = mockFetch; await retryPaymentCheckouts({ database: db, config }, Date.now() + 11 * 60_000); }
      finally { globalThis.fetch = originalFetch; }
      const recovered = await service.getCheckout(unknown.id);
      assert.ok(recovered);
      assert.equal(recovered.id, unknown.id);
      assert.equal(recovered.status, "open");
      assert.equal(keys.length, 2);
      assert.equal(keys[1], keys[0]);
      assert.deepEqual(submittedLines, ["Product:1100:100:null:null", "Product:1100:100:null:null"]);
      assert.equal((await db.prepare("select status from payment_operation where object_id=?").bind(unknown.id).first<{ status: string }>())?.status, "succeeded");
      const limited = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), allowedOrigins: ["https://site.test"], resolveDriver: async () => ({
        ...driver, async getAccount() { throw new Error("Too many subrequests: sensitive detail"); },
      }) });
      await assert.rejects(() => limited.createCheckout({ ...input, idempotencyKey: "resource-limit" }), /^Error: Payment operation exceeded resource limits$/);
      assert.deepEqual(await db.prepare("select o.status,c.status as checkout_status from payment_operation o join payment_checkout c on c.id=o.object_id where o.kind='checkout' and o.idempotency_key=?").bind("resource-limit").first(), { status: "unknown", checkout_status: "unknown" });
    } finally {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("persists the intent before provider calls, recovers an unknown outcome and rejects changed inputs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "payment-checkout-"));
    const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
    const cache = await openCache({ CACHE_DIR: join(dir, "cache") });
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = createConfigService({ database: db, cache });
      await config.set("payment.driver.stripe", { value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      const keys: string[] = [];
      const service = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), allowedOrigins: ["https://site.test"], resolveDriver: async () => ({
        normalizeCheckout: normalizeStripeCheckout,
        async getAccount() { return { id: "acct_123" }; },
        async createCheckout(input) {
          keys.push(input.idempotencyKey);
          assert.ok(await db.prepare("select id from payment_checkout where id=?").bind(input.checkoutId).first());
          if (keys.length === 1) throw new Error("network timeout");
          return { id: `cs_${input.checkoutId}`, url: "https://checkout.stripe.com/pay/test", livemode: false, status: "open", mode: "payment", currency: "usd", amount_total: 1200, client_reference_id: input.checkoutId, metadata: { checkout_id: input.checkoutId }, success_url: input.successUrl, cancel_url: input.cancelUrl };
        },
      }) });
      const input: Parameters<Payment["createCheckout"]>[0] = {
        driver: "stripe", subject: { kind: "member", id: "member_1" }, reference: { kind: "order", id: "order_1" },
        purchase: { kind: "one_time", amount: { amount: 1200, currency: "USD" }, description: "Order" },
        idempotencyKey: "attempt-1", returnUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel",
      };
      const badPurchases: unknown[] = [
        { kind: "one_time", amount: { amount: 1200, currency: "USD" }, description: "Order", offerKey: "other" },
        { kind: "offer", offerKey: "pro", version: 1, amount: { amount: 1200, currency: "USD" } },
        { kind: "offer", offerKey: "pro", version: 0 },
        { kind: "one_time", amount: { amount: 1.5, currency: "USD" }, description: "Order" },
        { kind: "one_time", amount: { amount: 1200, currency: ["USD"] }, description: "Order" },
        { kind: "unexpected" },
      ];
      for (const purchase of badPurchases) {
        await assert.rejects(() => service.createCheckout({ ...input, purchase: purchase as typeof input.purchase }), TypeError);
      }
      assert.equal((await db.prepare("select count(*) as count from payment_operation").first<{ count: number }>())?.count, 0);
      await config.set("payment.driver.stripe", { value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret" }, visibility: "private" });
      await assert.rejects(() => service.createCheckout(input), /not configured/);
      assert.equal(keys.length, 0);
      await config.set("payment.driver.stripe", { value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      const unknown = await service.createCheckout(input);
      assert.equal(unknown.status, "unknown");
      await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      await assert.rejects(() => service.createCheckout({ ...input, idempotencyKey: "disabled" }), /driver is disabled/);
      await db.prepare("update payment_operation set updated_at=? where object_id=? and kind='checkout'").bind("2020-01-01T00:00:00.000Z", unknown.id).run();
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url, options) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
        if (path.endsWith("/checkout/sessions")) {
          keys.push(new Headers(options?.headers).get("idempotency-key")!);
          const body = options?.body as URLSearchParams;
          assert.equal(body.get("client_reference_id"), unknown.id);
          assert.equal(body.get("line_items[0][price_data][unit_amount]"), "1200");
          return Response.json({ id: `cs_${unknown.id}`, url: "https://checkout.stripe.com/pay/test", livemode: false, status: "open", mode: "payment", currency: "usd", amount_total: 1200, client_reference_id: unknown.id, metadata: { checkout_id: unknown.id }, success_url: body.get("success_url"), cancel_url: body.get("cancel_url") });
        }
        throw new Error(`Unexpected Stripe path ${path}`);
      };
      try {
        await config.set("payment.driver.stripe", { value: { enabled: true, mode: "test", accountId: "acct_other", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
        await retryPaymentCheckouts({ database: db, config });
        assert.equal(keys.length, 1);
        assert.equal((await service.getCheckout(unknown.id))?.status, "unknown");
        await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
        await db.prepare("update payment_operation set updated_at=? where object_id=? and kind='checkout'").bind("2020-01-01T00:00:00.000Z", unknown.id).run();
        await retryPaymentCheckouts({ database: db, config });
      } finally { globalThis.fetch = originalFetch; }
      const result = await service.getCheckout(unknown.id);
      assert.ok(result);
      assert.equal(result.id, unknown.id);
      assert.equal(result.status, "open");
      assert.equal(keys[0], keys[1]);
      assert.equal((await service.createCheckout(input)).id, result.id);
      assert.equal(keys.length, 2);
      await assert.rejects(() => service.createCheckout({ ...input, reference: { kind: "order", id: "order_2" } }), /idempotency key conflict/);
      await assert.rejects(() => service.createCheckout({ ...input, returnUrl: "https://attacker.test/" }), /return URL/);
      await config.set("payment.driver.stripe", { value: { enabled: true, mode: "test", accountId: "acct_other", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      await assert.rejects(() => service.createCheckout(input), /idempotency key conflict/);
      await config.set("payment.driver.stripe", { value: { enabled: true, mode: "live", accountId: "acct_123", apiKey: "sk_live_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      await assert.rejects(() => service.createCheckout(input), /idempotency key conflict/);
      assert.equal(keys.length, 2);
      await config.set("payment.driver.stripe", { value: { enabled: true, mode: "test", accountId: "acct_123", apiKey: "sk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
      await config.set("payment.driver.fake", { value: { enabled: true }, visibility: "private" });
      let fakeCalls = 0;
      const fakeScope = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => stripeIdempotencyWindowMs,
        parseCheckoutSettings: () => ({ accountId: "fake-account", mode: "test", apiKey: "fake", enabled: true }), resolveDriver: async () => ({
          async getAccount() { return { id: "fake-account" }; },
          async createCheckout(request) { fakeCalls += 1; return { id: `fake_${request.checkoutId}` }; },
          normalizeCheckout(response) { return { id: String(response.id), url: "https://fake.test/checkout" }; },
        }) });
      await assert.rejects(() => fakeScope.createCheckout({ ...input, driver: "fake" }), /idempotency key conflict/);
      const callsBeforeRace = keys.length;
      const crossSource = await Promise.allSettled([
        service.createCheckout({ ...input, idempotencyKey: "cross-source-race" }),
        fakeScope.createCheckout({ ...input, driver: "fake", idempotencyKey: "cross-source-race" }),
      ]);
      assert.equal(crossSource.filter((item) => item.status === "fulfilled").length, 1);
      const conflict = crossSource.find((item) => item.status === "rejected");
      assert.ok(conflict && conflict.status === "rejected");
      assert.match(String(conflict.reason), /idempotency key conflict/);
      assert.equal(keys.length - callsBeforeRace + fakeCalls, 1);
      const concurrent = { ...input, idempotencyKey: "concurrent" };
      const [first, second] = await Promise.all([service.createCheckout(concurrent), service.createCheckout(concurrent)]);
      assert.equal(first.id, second.id);
      assert.equal(first.status, "open");
      assert.equal(second.status, "open");
      let submitted = false;
      const mismatched = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), allowedOrigins: ["https://site.test"], resolveDriver: async () => ({
        normalizeCheckout: normalizeStripeCheckout,
        async getAccount() { return { id: "acct_other" }; },
        async createCheckout() { submitted = true; return {}; },
      }) });
      const stale = await mismatched.createCheckout({ ...input, idempotencyKey: "wrong-account" });
      assert.equal(stale.status, "unknown");
      assert.equal(submitted, false);
      await db.prepare("update payment_operation set created_at=?,updated_at=?,retry_until=? where object_id=? and kind='checkout'")
        .bind("2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", stale.id).run();
      const fetchBeforeStale = globalThis.fetch;
      let createCalls = 0;
      let providerAmount = 1199;
      let callback = `https://site.test/success?payment_checkout=${stale.id}`;
      let duplicate = false;
      globalThis.fetch = async (url, options) => {
        const parsed = new URL(String(url));
        if (options?.method === "POST") { createCalls += 1; throw new Error("Expired idempotency key must not be replayed"); }
        if (parsed.pathname.endsWith("/account")) return Response.json({ id: "acct_123" });
        if (parsed.pathname.endsWith("/checkout/sessions")) {
          if (!parsed.searchParams.get("starting_after")) return Response.json({ has_more: true, data: [{ id: "cs_other", metadata: {}, client_reference_id: "other" }] });
          assert.equal(parsed.searchParams.get("starting_after"), "cs_other");
          const match = { id: "cs_found", metadata: { checkout_id: stale.id }, client_reference_id: stale.id };
          return Response.json({ has_more: false, data: duplicate ? [match, { ...match, id: "cs_duplicate" }] : [match] });
        }
        if (parsed.pathname.endsWith("/checkout/sessions/cs_found")) return Response.json({ id: "cs_found", livemode: false, metadata: { checkout_id: stale.id }, client_reference_id: stale.id, status: "open", mode: "payment", currency: "usd", amount_total: providerAmount, success_url: callback, cancel_url: `https://site.test/cancel?payment_checkout=${stale.id}`, url: "https://checkout.stripe.com/pay/test" });
        throw new Error(`Unexpected Stripe path ${parsed.pathname}`);
      };
      const staleAgain = () => db.prepare("update payment_operation set updated_at=? where object_id=? and kind='checkout'").bind("2020-01-01T00:00:00.000Z", stale.id).run();
      try {
        await retryPaymentCheckouts({ database: db, config });
        assert.equal((await service.getCheckout(stale.id))?.status, "unknown");
        providerAmount = 1200;
        callback = "https://attacker.test/";
        await staleAgain();
        await retryPaymentCheckouts({ database: db, config });
        assert.equal((await service.getCheckout(stale.id))?.status, "unknown");
        callback = `https://site.test/success?payment_checkout=${stale.id}`;
        duplicate = true;
        await staleAgain();
        await retryPaymentCheckouts({ database: db, config });
        assert.equal((await service.getCheckout(stale.id))?.status, "unknown");
        duplicate = false;
        await staleAgain();
        await retryPaymentCheckouts({ database: db, config });
        assert.equal((await service.getCheckout(stale.id))?.status, "open");
      } finally { globalThis.fetch = fetchBeforeStale; }
      assert.equal(createCalls, 0);
      const conflicting = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), allowedOrigins: ["https://site.test"], resolveDriver: async () => ({
        normalizeCheckout: normalizeStripeCheckout,
        async getAccount() { return { id: "acct_123" }; },
        async createCheckout(request) {
          await db.prepare("update payment_checkout set provider_checkout_id=? where id=?").bind("cs_preexisting", request.checkoutId).run();
          return { id: "cs_conflicting", livemode: false, status: "open", mode: "payment", amount_total: 1200, currency: "usd", client_reference_id: request.checkoutId,
            metadata: { checkout_id: request.checkoutId }, success_url: request.successUrl, cancel_url: request.cancelUrl, url: "https://checkout.stripe.com/pay/test" };
        },
      }) });
      const conflictingResult = await conflicting.createCheckout({ ...input, idempotencyKey: "provider-conflict" });
      assert.equal(conflictingResult.status, "unknown");
      assert.equal(conflictingResult.url, undefined);
      assert.equal((await db.prepare("select provider_checkout_id from payment_checkout where id=?").bind(conflictingResult.id).first<{ provider_checkout_id: string }>())?.provider_checkout_id, "cs_preexisting");
      const conflictOperation = await db.prepare("select status,error from payment_operation where object_id=?").bind(conflictingResult.id).first<{ status: string; error: string | null }>();
      assert.equal(conflictOperation?.status, "unknown");
      assert.equal(conflictOperation?.error, "Payment checkout outcome could not be confirmed");
      for (const mismatch of ["amount", "currency", "reference", "callback", "url"]) {
        const invalid = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), allowedOrigins: ["https://site.test"], resolveDriver: async () => ({
        normalizeCheckout: normalizeStripeCheckout,
          async getAccount() { return { id: "acct_123" }; },
          async createCheckout(request) { return { id: `cs_bad_${mismatch}`, livemode: false, status: "open", mode: "payment",
            amount_total: mismatch === "amount" ? 1199 : 1200, currency: mismatch === "currency" ? "eur" : "usd",
            client_reference_id: mismatch === "reference" ? "other" : request.checkoutId, metadata: { checkout_id: request.checkoutId },
            success_url: mismatch === "callback" ? "https://attacker.test/" : request.successUrl, cancel_url: request.cancelUrl,
            url: mismatch === "url" ? "https://user:pass@checkout.stripe.com/" : "https://checkout.stripe.com/pay/test" }; },
        }) });
        const rejected = await invalid.createCheckout({ ...input, idempotencyKey: `invalid-${mismatch}` });
        assert.equal(rejected.status, "unknown");
        assert.equal(rejected.url, undefined);
      }
      await config.set("payment.driver.fake", { visibility: "private", value: { tenant: "fake-account", token: "fake-token" } });
      const alternate = createCheckoutService({ database: db, config, retryWindowMs: () => stripeIdempotencyWindowMs, parseCheckoutSettings: (key, value) => {
        assert.equal(key, "fake");
        if (value.tenant !== "fake-account" || value.token !== "fake-token") throw new Error("Invalid fake config");
        return { accountId: "fake-account", mode: "test", apiKey: "fake-token", enabled: true };
      }, allowedOrigins: ["https://site.test"], resolveDriver: async () => ({
        async getAccount() { return { id: "fake-account" }; },
        async createCheckout(request) { return { reference: request.checkoutId, destination: "https://provider.test/checkout" }; },
        normalizeCheckout(response, expected) {
          assert.equal(response.reference, expected.checkoutId);
          assert.deepEqual(expected.amount, { amount: 1200, currency: "USD" });
          assert.equal(expected.mode, "test");
          return { id: `alternate_${expected.checkoutId}`, url: String(response.destination) };
        },
      }) });
      const alternateResult = await alternate.createCheckout({ ...input, driver: "fake", idempotencyKey: "alternate-response" });
      assert.equal(alternateResult.status, "open");
      assert.equal(alternateResult.url, "https://provider.test/checkout");
      assert.equal(alternateResult.driver, "fake");
      let sdkProviderCalls = 0;
      const sdkService = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => stripeIdempotencyWindowMs,
        parseCheckoutSettings: () => ({ accountId: "fake-account", mode: "test", apiKey: "fake-token", enabled: true }), resolveDriver: async () => ({
          async getAccount() { return { id: "fake-account" }; }, async createCheckout() { sdkProviderCalls += 1; return { reference: "remote-sdk" }; },
          normalizeCheckout() { return { id: "remote-sdk", clientAction: { sdk: "fake-sdk", data: { token: "client-token", options: { locale: "en" } } } }; },
        }) });
      const sdkCheckout = await sdkService.createCheckout({ ...input, driver: "fake", idempotencyKey: "sdk-checkout" });
      assert.deepEqual(sdkCheckout.clientAction, { sdk: "fake-sdk", data: { token: "client-token", options: { locale: "en" } } });
      assert.equal(sdkCheckout.url, undefined);
      assert.deepEqual((await sdkService.getCheckout(sdkCheckout.id))?.clientAction, sdkCheckout.clientAction);
      assert.equal((await sdkService.createCheckout({ ...input, driver: "fake", idempotencyKey: "sdk-checkout" })).id, sdkCheckout.id);
      assert.equal(sdkProviderCalls, 1);
      await db.prepare("update payment_checkout set status='completed' where id=?").bind(sdkCheckout.id).run();
      assert.equal((await sdkService.getCheckout(sdkCheckout.id))?.clientAction, undefined);
      const invalidActions: unknown[] = [
        { id: "sdk_invalid_1", clientAction: { sdk: "https://unsafe.test/sdk.js", data: {} } },
        { id: "sdk_invalid_2", clientAction: { sdk: "fake-sdk", data: { token: "x".repeat(17 * 1024) } } },
        { id: "sdk_invalid_3", clientAction: { sdk: "fake-sdk", data: { invalid: Infinity } } },
        { id: "sdk_invalid_4", url: "https://provider.test/checkout", clientAction: { sdk: "fake-sdk", data: {} } },
      ];
      for (const [index, action] of invalidActions.entries()) {
        const invalidService = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => stripeIdempotencyWindowMs,
          parseCheckoutSettings: () => ({ accountId: "fake-account", mode: "test", apiKey: "fake-token", enabled: true }), resolveDriver: async () => ({
            async getAccount() { return { id: "fake-account" }; }, async createCheckout() { return {}; },
            normalizeCheckout() { return action as ReturnType<CheckoutDriver["normalizeCheckout"]>; },
          }) });
        const rejected = await invalidService.createCheckout({ ...input, driver: "fake", idempotencyKey: `invalid-sdk-${index}` });
        assert.equal(rejected.status, "unknown");
        assert.equal(rejected.clientAction, undefined);
      }
      let retryWindow = 60_000;
      let retryCalls = 0;
      const expiring = createCheckoutService({ database: db, config, allowedOrigins: ["https://site.test"], retryWindowMs: () => retryWindow,
        parseCheckoutSettings: () => ({ accountId: "fake-account", mode: "test", apiKey: "fake-token", enabled: true }), resolveDriver: async () => ({
          async getAccount() { return { id: "fake-account" }; },
          async createCheckout() { retryCalls += 1; throw new Error("unknown provider outcome"); },
          normalizeCheckout() { throw new Error("unexpected response"); },
        }) });
      const retryInput = { ...input, driver: "fake", idempotencyKey: "expiring-window" };
      const unknownFake = await expiring.createCheckout(retryInput);
      assert.equal(unknownFake.status, "unknown");
      await db.prepare("update payment_operation set created_at=? where object_id=?").bind(new Date(Date.now() - 30_000).toISOString(), unknownFake.id).run();
      retryWindow = 1_000;
      assert.equal((await expiring.createCheckout(retryInput)).status, "unknown");
      assert.equal(retryCalls, 1);
      retryWindow = stripeIdempotencyWindowMs;
      assert.equal((await expiring.createCheckout(retryInput)).status, "unknown");
      assert.equal(retryCalls, 1);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

});
