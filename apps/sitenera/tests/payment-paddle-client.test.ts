import assert from "node:assert/strict";
import { it } from "node:test";
import { createPaddleClient } from "@service/common/payment/drivers/paddle-client.ts";

const notificationId = `ntfset_${"a".repeat(26)}`;
const transactionId = `txn_${"b".repeat(26)}`;
const subscriptionId = `sub_${"c".repeat(26)}`;

it("uses the configured API host, verifies the notification destination, and sends cancellation and refund requests", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const client = createPaddleClient({ accountId: notificationId, mode: "test", apiKey: "pdl_secret" }, { fetch: async (url, init) => {
    requests.push({ url: String(url), init: init! });
    if (String(url).endsWith(`/notification-settings/${notificationId}`)) return Response.json({ data: { id: notificationId, type: "url" } });
    return Response.json({ data: { id: "result" } });
  } });
  assert.deepEqual(await client.getAccount(), { id: notificationId });
  await client.getTransaction(transactionId);
  await client.cancelSubscription(subscriptionId, "period_end");
  await client.createAdjustment({ action: "refund", type: "full", transaction_id: transactionId, reason: "Customer request" });
  assert.ok(requests.every((request) => request.url.startsWith("https://sandbox-api.paddle.com/")));
  assert.ok(requests.every((request) => request.init.redirect === "error" && request.init.cache === "no-store"));
  assert.equal(new Headers(requests[0]!.init.headers).get("authorization"), "Bearer pdl_secret");
  assert.deepEqual(JSON.parse(String(requests[2]!.init.body)), { effective_from: "next_billing_period" });
  assert.equal(new Headers(requests[3]!.init.headers).get("idempotency-key"), null);
  assert.throws(() => client.getTransaction("../../../other"), /Invalid Paddle identity/);
});

it("rejects unexpected account responses and hides sensitive transport errors", async () => {
  const settings = { accountId: notificationId, mode: "live" as const, apiKey: "secret" };
  const client = createPaddleClient(settings, { fetch: async () => { throw new Error("secret and request details"); } });
  await assert.rejects(() => client.getAccount(), (error: unknown) => error instanceof Error && error.message === "Paddle request failed");
  const mismatch = createPaddleClient(settings, { fetch: async () => Response.json({ data: { id: "other", type: "url" } }) });
  await assert.rejects(() => mismatch.getAccount(), /Invalid Paddle notification setting/);
});

it("uses only a validated transaction cursor when following Paddle pagination", async () => {
  const paths: string[] = [];
  let next = `https://sandbox-api.paddle.com/transactions?subscription_id=${subscriptionId}&after=${transactionId}`;
  const client = createPaddleClient({ accountId: notificationId, mode: "test", apiKey: "secret" }, { fetch: async (url) => {
    paths.push(String(url));
    return Response.json({ data: [{ id: transactionId }], meta: { pagination: { next, has_more: true } } });
  } });
  assert.equal((await client.listSubscriptionTransactions(subscriptionId, null)).next, transactionId);
  await assert.rejects(() => client.listSubscriptionTransactions(subscriptionId, transactionId), /Invalid Paddle transaction page/);
  next = `https://evil.example/transactions?after=${transactionId}`;
  await assert.rejects(() => client.listSubscriptionTransactions(subscriptionId, null), /Invalid Paddle transaction page/);
  assert.ok(paths.every((path) => path.startsWith("https://sandbox-api.paddle.com/transactions?subscription_id=")));
});

it("creates a tax-inclusive recurring trial and verifies the checkout transaction and approved page", async () => {
  const { createPaddleDriver } = await import("@service/common/payment/drivers/paddle.ts");
  const settings = { accountId: notificationId, mode: "test" as const, apiKey: "secret", options: { checkoutPage: "https://shop.example/buy", taxCategory: "saas", clientToken: `test_${"t".repeat(27)}` } };
  let requested: Record<string, unknown> | undefined;
  let paidTrial = false;
  const client = createPaddleDriver(settings, { fetch: async (_url, init) => {
    requested = JSON.parse(String(init?.body));
    const price = { tax_mode: "internal", unit_price: { amount: "1200", currency_code: "USD" }, billing_cycle: { interval: "month", frequency: 1 }, trial_period: { interval: "day", frequency: 7, unit_price: paidTrial ? { amount: "100", currency_code: "USD" } : null } };
    return Response.json({ data: { id: transactionId, status: "draft", currency_code: "USD", checkout: { url: `https://shop.example/buy?_ptxn=${transactionId}` },
      custom_data: { checkout_id: "local", success_url: "https://shop.example/success" }, items: [{ quantity: 1, price }] } });
  } });
  const input = { checkoutId: "local", successUrl: "https://shop.example/success", kind: "recurring" as const, price: { amount: { amount: 1200, currency: "USD" }, description: "Plan", interval: "month" as const }, trialDays: 7 };
  const result = await client.createCheckout(input);
  assert.equal(client.normalizeCheckout(result, { checkoutId: "local", mode: "test", kind: "recurring", amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: "https://shop.example/cancel" }).id, transactionId);
  const item = (requested?.items as Array<Record<string, unknown>>)[0]!;
  assert.deepEqual((item.price as Record<string, unknown>).trial_period, { interval: "day", frequency: 7 });
  assert.throws(() => client.normalizeCheckout({ ...result, checkout: { url: `https://evil.example/buy?_ptxn=${transactionId}` } }, { checkoutId: "local", mode: "test", kind: "recurring", amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: "https://shop.example/cancel" }), /Invalid/);
  paidTrial = true;
  await assert.rejects(() => client.createCheckout(input), /Invalid Paddle transaction/);
});

it("requests a tax-inclusive partial refund of the verified line and checks its returned total", async () => {
  const { createPaddleDriver } = await import("@service/common/payment/drivers/paddle.ts");
  const lineId = `txnitm_${"d".repeat(26)}`;
  const adjustmentId = `adj_${"e".repeat(26)}`;
  let posted: Record<string, unknown> | undefined;
  const client = createPaddleDriver({ accountId: notificationId, mode: "test", apiKey: "secret", options: { checkoutPage: "https://shop.example/buy", taxCategory: "saas", clientToken: `test_${"t".repeat(27)}` } }, { fetch: async (url, init) => {
    if (String(url).endsWith(`/transactions/${transactionId}`)) return Response.json({ data: { id: transactionId, status: "completed", currency_code: "USD", details: { totals: { grand_total: "1200" }, line_items: [{ id: lineId }] } } });
    posted = JSON.parse(String(init?.body));
    return Response.json({ data: { id: adjustmentId, status: "pending_approval", action: "refund", transaction_id: transactionId, currency_code: "USD", totals: { total: "500" } } });
  } });
  const result = await client.createRefund({ chargeId: transactionId, amount: 500, currency: "USD" });
  assert.deepEqual(posted, { action: "refund", type: "partial", tax_mode: "internal", transaction_id: transactionId, reason: "Refund requested", items: [{ item_id: lineId, type: "partial", amount: "500" }] });
  assert.deepEqual(client.normalizeRefund(result, { chargeId: transactionId, amount: 500, currency: "USD", mode: "test" }), { id: adjustmentId, status: "pending" });
  assert.throws(() => client.normalizeRefund(result, { chargeId: transactionId, amount: 499, currency: "USD", mode: "test" }), /Invalid/);
  await assert.rejects(() => client.createRefund({ chargeId: transactionId, amount: 1201, currency: "USD" }), /cannot be refunded/);
});
