import assert from "node:assert/strict";
import { it } from "node:test";
import { createCreemClient } from "@service/common/payment/drivers/creem-client.ts";

it("uses the configured environment, verifies store identity, and sends the documented refund request", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const settings = { accountId: "sto_123", mode: "test" as const, apiKey: "creem_test_secret", options: { webhookId: "wh_123" } };
  const client = createCreemClient(settings, { fetch: async (url, init) => {
    requests.push({ url: String(url), init: init! });
    if (String(url).endsWith("/v1/webhooks/wh_123")) return Response.json({ id: "wh_123", store_id: "sto_123", mode: "test" });
    return Response.json({ status: "pending" });
  } });
  assert.deepEqual(await client.getAccount(), { id: "sto_123" });
  await client.createProduct({ name: "Product" }, "operation-product");
  await client.refundTransaction("tran_123");
  assert.ok(requests.every((request) => request.url.startsWith("https://test-api.creem.io/v1/")));
  assert.ok(requests.every((request) => request.init.redirect === "error" && request.init.cache === "no-store"));
  assert.equal(new Headers(requests[1]!.init.headers).get("idempotency-key"), "operation-product");
  assert.equal(new Headers(requests[2]!.init.headers).get("idempotency-key"), null);
  assert.deepEqual(JSON.parse(String(requests[2]!.init.body)), { transaction_id: "tran_123" });
  assert.throws(() => client.refundTransaction("../../../bad"), /Invalid Creem identity/);
});

it("does not disclose credentials or provider response content in failures", async () => {
  const client = createCreemClient({ accountId: "sto_123", mode: "live", apiKey: "secret", options: { webhookId: "wh_123" } }, { fetch: async () => { throw new Error("secret detail"); } });
  await assert.rejects(() => client.getAccount(), (error: unknown) => error instanceof Error && error.message === "Creem request failed");
  const wrong = createCreemClient({ accountId: "sto_123", mode: "test", apiKey: "secret", options: { webhookId: "wh_123" } }, { fetch: async () => Response.json({ id: "wh_123", store_id: "sto_other", mode: "prod" }) });
  await assert.rejects(() => wrong.getAccount(), /Invalid Creem webhook response/);
});

it("creates a verified recurring trial checkout and handles asynchronous full refunds", async () => {
  const { createCreemDriver } = await import("@service/common/payment/drivers/creem.ts");
  const settings = { accountId: "sto_123", mode: "test" as const, apiKey: "secret", options: { webhookId: "wh_123", taxCategory: "saas" } };
  let transactionStatus = "paid";
  let refundCalls = 0;
  const client = createCreemDriver(settings, { fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/products") return Response.json({ id: "prod_123", mode: "test", price: 1200, currency: "USD", billing_type: "recurring", billing_period: "every-month", trial_period_days: 7, trial_price: null, tax_mode: "inclusive", tax_category: "saas" });
    if (path === "/v1/checkouts") {
      assert.deepEqual(JSON.parse(String(init?.body)), { product_id: "prod_123", request_id: "checkout", success_url: "https://site.test/return", metadata: { checkout_id: "checkout" } });
      return Response.json({ id: "ch_123", mode: "test", status: "pending", request_id: "checkout", product: "prod_123", success_url: "https://site.test/return", checkout_url: "https://checkout.creem.io/pay/ch_123" });
    }
    if (path === "/v1/transactions") return Response.json({ id: "tran_123", mode: "test", status: transactionStatus, amount_paid: 1200, refunded_amount: null, currency: "USD" });
    if (path === "/v1/refunds") { refundCalls += 1; return Response.json({ status: "requiresAction" }); }
    throw new Error("unexpected request");
  } });
  const input = { checkoutId: "checkout", idempotencyKey: "operation", successUrl: "https://site.test/return", kind: "recurring" as const, price: { amount: { amount: 1200, currency: "USD" }, description: "Plan", interval: "month" as const }, trialDays: 7 };
  const result = await client.createCheckout(input);
  const expected = { checkoutId: input.checkoutId, mode: "test" as const, kind: "recurring" as const, amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: "https://site.test/cancel" };
  assert.equal(client.normalizeCheckout(result, expected).id, "ch_123");
  assert.throws(() => client.normalizeCheckout(result, { ...expected, amount: { amount: 1300, currency: "USD" } }), /Invalid/);
  const refund = await client.createRefund({ chargeId: "tran_123", amount: 1200, currency: "USD" });
  assert.deepEqual(client.normalizeRefund(refund, { chargeId: "tran_123", amount: 1200, currency: "USD", mode: "test" }), { id: null, status: "pending" });
  transactionStatus = "partially_refunded";
  await assert.rejects(() => client.createRefund({ chargeId: "tran_123", amount: 1200, currency: "USD" }), /cannot be refunded/);
  assert.equal(refundCalls, 1);
});
