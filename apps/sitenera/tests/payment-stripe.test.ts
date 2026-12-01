import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { reconcileStripeSubscription } from "@service/common/payment/drivers/stripe-subscription.ts";
import { parseStripeCheckoutSettings, parseStripeSourceSettings } from "@service/common/payment/drivers/stripe-config.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { assertMoney } from "@service/common/payment/contracts.ts";
import { createStripeDriver, normalizeStripeRefund, stripeApiVersion, stripeCapabilities, StripeRequestError, verifyStripeWebhook } from "@service/common/payment/drivers/stripe.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { definePaymentDriver, definePaymentRegistry } from "@service/common/payment/registry.ts";

describe("payment Stripe protocol", () => {
  it("accepts restricted and secret keys only for the configured environment", () => {
    for (const mode of ["test", "live"] as const) {
      for (const kind of ["rk", "sk"]) {
        const apiKey = `${kind}_${mode}_example`;
        const source = { mode, accountId: "acct_123", apiKey, webhookSecret: "whsec_example", enabled: true };
        assert.equal(parseStripeSourceSettings(source).apiKey, apiKey);
        assert.equal(parseStripeCheckoutSettings(source).apiKey, apiKey);
        assert.throws(() => parseStripeSourceSettings({ ...source, mode: mode === "test" ? "live" : "test" }));
      }
    }
    for (const apiKey of ["pk_test_example", "rk_test_", "rk_test_example\nextra"]) {
      assert.throws(() => parseStripeSourceSettings({ mode: "test", accountId: "acct_123", apiKey }));
    }
  });

  it("aborts a stalled provider request within the configured timeout", async () => {
    let aborted = false;
    const driver = createStripeDriver({ apiKey: "sk_test_secret", timeoutMs: 10, fetch: async (_url, options) =>
      new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("request aborted"));
      }, { once: true })) });
    await assert.rejects(() => driver.getAccount(), /request aborted/);
    assert.equal(aborted, true);
    assert.throws(() => createStripeDriver({ apiKey: "sk_test_secret", timeoutMs: 0 }), /Invalid Stripe timeout/);
  });

  it("verifies exact bytes, accepts rotated signatures, rejects tampering and stale timestamps", async () => {
    const body = new TextEncoder().encode('{"id":"evt_1", "type":"charge.succeeded", "livemode":false, "data":{"object":{"id":"ch_1"}}}');
    const signature = createHmac("sha256", "whsec_test").update("1700000000.").update(body).digest("hex");
    const input = { body, signature: `t=1700000000,v1=${"0".repeat(64)},v1=${signature}`, secret: "whsec_test", now: 1700000000000 };
    assert.equal((await verifyStripeWebhook(input)).id, "evt_1");
    await assert.rejects(() => verifyStripeWebhook({ ...input, body: new Uint8Array([...body, 32]) }), /signature/);
    await assert.rejects(() => verifyStripeWebhook({ ...input, now: input.now + 301_000 }), /Expired/);
    await assert.rejects(() => verifyStripeWebhook({ ...input, secret: "other" }), /signature/);
    await assert.rejects(() => verifyStripeWebhook({ ...input, signature: `t=1700000000,t=1700000000,v1=${signature}` }), /signature/);
  });

  it("passes itemized one-time checkout lines without changing the total", async () => {
    let captured: URLSearchParams | undefined;
    const driver = createStripeDriver({ apiKey: "rk_test_example", fetch: async (_url, options) => {
      captured = options?.body as URLSearchParams;
      return Response.json({ id: "cs_1" });
    } });
    await driver.createCheckout({ checkoutId: "co_1", idempotencyKey: "checkout-1", successUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel", kind: "one_time",
      price: { amount: { amount: 106, currency: "USD" }, description: "Order" },
      lineItems: [{ name: "Shirt", unitAmount: 33, quantity: 1 }, { name: "Shirt", unitAmount: 34, quantity: 2 }, { name: "Shipping", unitAmount: 5, quantity: 1 }] });
    assert.equal(captured?.get("line_items[0][price_data][unit_amount]"), "33");
    assert.equal(captured?.get("line_items[1][quantity]"), "2");
    assert.equal(captured?.get("line_items[2][price_data][product_data][name]"), "Shipping");
    await assert.rejects(() => driver.createCheckout({ checkoutId: "co_2", idempotencyKey: "checkout-2", successUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel", kind: "one_time", price: { amount: { amount: 106, currency: "USD" }, description: "Order" }, lineItems: [{ name: "Wrong", unitAmount: 105, quantity: 1 }] }), /do not match/);
  });

  it("constructs hosted checkout, refunds, cancellation, and fixed-version requests", async () => {
    const requests: { url: string; method: string; headers: Headers; body: URLSearchParams | undefined }[] = [];
    const driver = createStripeDriver({ apiKey: "sk_test_secret", fetch: async (url, options) => {
      requests.push({ url: String(url), method: options?.method ?? "GET", headers: new Headers(options?.headers), body: options?.body as URLSearchParams | undefined });
      return Response.json({ id: "result" });
    } });
    await driver.createCheckout({ checkoutId: "co_1", idempotencyKey: "create-1", successUrl: "https://site.test/success", cancelUrl: "https://site.test/cancel", kind: "recurring", price: { amount: { amount: 2900, currency: "USD" }, description: "Pro", interval: "month" }, trialDays: 14 });
    assert.equal(requests[0]?.url, "https://api.stripe.com/v1/checkout/sessions");
    assert.equal(requests[0]?.headers.get("stripe-version"), stripeApiVersion);
    assert.equal(requests[0]?.headers.get("idempotency-key"), "create-1");
    assert.equal(requests[0]?.body?.get("line_items[0][price_data][recurring][interval]"), "month");
    assert.equal(requests[0]?.body?.get("subscription_data[trial_period_days]"), "14");
    await driver.createRefund({ chargeId: "ch_1", amount: 500, idempotencyKey: "refund-1" });
    assert.equal(requests[1]?.body?.get("amount"), "500");
    assert.equal(requests[1]?.headers.get("idempotency-key"), "refund-1");
    await driver.cancelSubscription({ id: "sub_1", when: "period_end", idempotencyKey: "cancel-1" });
    assert.equal(requests[2]?.body?.get("cancel_at_period_end"), "true");
    await driver.cancelSubscription({ id: "sub_1", when: "now", idempotencyKey: "cancel-2" });
    assert.equal(requests[3]?.method, "DELETE");
    assert.equal(requests[3]?.headers.has("idempotency-key"), false);
    await driver.getInvoice("in_1");
    await driver.getInvoicePayment("inpay_1");
    await driver.listInvoicePayments("in_1");
    assert.equal(requests[4]?.url, "https://api.stripe.com/v1/invoices/in_1");
    assert.equal(requests[5]?.url, "https://api.stripe.com/v1/invoice_payments/inpay_1");
    assert.equal(requests[6]?.url, "https://api.stripe.com/v1/invoice_payments?invoice=in_1&limit=100");
    await driver.listInvoicePayments("in_1", "inpay_1");
    assert.equal(requests[7]?.url, "https://api.stripe.com/v1/invoice_payments?invoice=in_1&limit=100&starting_after=inpay_1");
  });

  it("checks amounts and exposes provider failures without leaking credentials", async () => {
    assert.throws(() => assertMoney({ amount: 1.1, currency: "USD" }));
    assert.throws(() => assertMoney({ amount: 1, currency: "usd" }));
    for (const invalid of [null, { amount: 1, currency: ["USD"] }, { amount: 1, currency: { toString() { return "USD"; } } }]) {
      assert.throws(() => assertMoney(invalid as Parameters<typeof assertMoney>[0]), /Invalid payment amount or currency/);
    }
    const driver = createStripeDriver({ apiKey: "sk_test_secret", fetch: async () => Response.json({ error: { code: "invalid_request", message: "private detail" } }, { status: 400 }) });
    await assert.rejects(() => driver.getCharge("ch_1"), (error: unknown) => error instanceof StripeRequestError && error.status === 400 && !error.message.includes("private"));
  });

  it("validates and normalizes refund observations", () => {
    const expected = { chargeId: "ch_1", amount: 500, currency: "USD", mode: "test" as const };
    const refund = { id: "re_1", charge: "ch_1", amount: 500, currency: "usd", status: "requires_action" };
    assert.deepEqual(normalizeStripeRefund(refund, expected), { id: "re_1", status: "pending" });
    assert.deepEqual(normalizeStripeRefund({ ...refund, status: "canceled" }, expected), { id: "re_1", status: "failed" });
    for (const mismatch of [{ charge: "ch_other" }, { amount: 499 }, { currency: "eur" }, { livemode: true }, { status: "other" }, { id: "" }]) {
      assert.throws(() => normalizeStripeRefund({ ...refund, ...mismatch }, expected), /Invalid provider refund response/);
    }
  });

  it("validates registry identities without loading unused drivers", () => {
    let loaded = false;
    const driver = definePaymentDriver({ key: "stripe", idempotencyWindowMs: stripeIdempotencyWindowMs, parseCheckoutSettings: parseStripeCheckoutSettings, parseSourceSettings: parseStripeSourceSettings, reconcileSubscription: reconcileStripeSubscription, capabilities: stripeCapabilities, load: async () => { loaded = true; return createStripeDriver; } });
    const registry = definePaymentRegistry({ drivers: [driver] });
    assert.equal(loaded, false);
    assert.throws(() => definePaymentDriver({ ...driver, key: [driver.key] } as unknown as typeof driver), /Invalid payment driver definition/);
    assert.throws(() => definePaymentDriver({ ...driver, reconcileSubscription: undefined }), /reconciler is required/);
    assert.throws(() => definePaymentDriver({ ...driver, idempotencyWindowMs: 0 }), /Invalid payment retry window/);
    assert.throws(() => definePaymentDriver({ ...driver, idempotencyWindowMs: Number.MAX_SAFE_INTEGER }), /Invalid payment retry window/);
    assert.throws(() => definePaymentRegistry({ drivers: [driver, driver] }), /Duplicate payment driver/);
  });

  it("creates payment tables with scoped provider event uniqueness", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-payment-"));
    const db = createSqliteDatabase(join(directory, "test.sqlite"), await loadSqliteConstructor());
    try {
      db.execute(renderSqlSchema(applicationDatabaseSchema));
      const insert = (id: string, mode: string) => db.prepare(
        "insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)",
      ).bind(id, "stripe", "acct_1", mode, "evt_1", "charge.succeeded", "received", "{}", "2026-01-01", "2026-01-01").run();
      await insert("one", "test");
      await assert.rejects(() => insert("two", "test"));
      await insert("three", "live");
    } finally {
      db.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
