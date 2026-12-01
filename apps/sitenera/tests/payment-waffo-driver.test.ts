import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { it } from "node:test";
import { parseWaffoCheckoutSettings } from "@service/common/payment/drivers/waffo-config.ts";
import { createWaffoDriver } from "@service/common/payment/drivers/waffo.ts";
import { matchesWaffoMoney, waffoMoney } from "@service/common/payment/drivers/waffo-money.ts";

it("creates a trial product and a token-free checkout with separate idempotency keys", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const store = `STO_${"s".repeat(22)}`, productId = `PROD_${"p".repeat(22)}`, sessionId = `CHK_${"c".repeat(22)}`;
  const settings = parseWaffoCheckoutSettings({ enabled: true, mode: "test", accountId: `MER_${"m".repeat(22)}`, apiKey: keys.privateKey, storeId: store, taxCategory: "saas" });
  const requests: Array<{ path: string; key: string | null; body: Record<string, unknown> }> = [];
  const driver = createWaffoDriver(settings, { fetch: async (url, init) => {
    const path = new URL(String(url)).pathname, body = JSON.parse(String(init?.body));
    requests.push({ path, key: new Headers(init?.headers).get("x-idempotency-key"), body });
    if (path === "/v1/actions/subscription-product/create-product") return Response.json({ data: { product: { ...body, id: productId } } });
    if (path === "/v1/actions/checkout/create-session") return Response.json({ data: { sessionId, checkoutUrl: `https://pancake.waffo.ai/store/test/checkout/${sessionId}`, expiresAt: "2027-01-01T00:00:00Z" } });
    if (path === "/v1/actions/auth/issue-session-token") return Response.json({ data: { token: "abc.def.ghi", expiresAt: "2027-01-01T00:00:00Z" } });
    throw new Error("Unexpected request");
  } });
  const input = { checkoutId: "checkout", idempotencyKey: "operation", successUrl: "https://shop.example/return", kind: "recurring" as const, price: { description: "Plan", amount: { amount: 1250, currency: "USD" }, interval: "month" as const }, trialDays: 7 };
  const result = await driver.createCheckout(input);
  const normalized = driver.normalizeCheckout(result, { checkoutId: "checkout", mode: "test", kind: "recurring", amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: "https://shop.example/cancel" });
  assert.equal(normalized.clientAction.sdk, "waffo");
  assert.equal(JSON.stringify(normalized).includes("token"), false);
  assert.deepEqual(requests.map((request) => request.key), ["operation-product", "operation-session"]);
  assert.equal(requests[0]?.body.billingPeriod, "monthly");
  assert.deepEqual(requests[0]?.body.metadata, { checkoutId: "checkout", trialDays: 7 });
  assert.equal(requests[1]?.body.orderMerchantExternalId, "checkout");
  assert.equal(requests[1]?.body.withTrial, true);
  const opened = await driver.openCheckout({ action: normalized.clientAction, subjectIdentity: `sitenera_${"a".repeat(64)}` });
  assert.equal(opened.url, `https://pancake.waffo.ai/store/test/checkout/${sessionId}#token=abc.def.ghi`);
  assert.equal(requests[2]?.body.buyerIdentity, `sitenera_${"a".repeat(64)}`);
  assert.throws(() => driver.normalizeCheckout({ ...result, checkoutUrl: `https://evil.example/store/test/checkout/${sessionId}` }, { checkoutId: "checkout", mode: "test", kind: "recurring", amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: "https://shop.example/cancel" }), /Invalid Waffo checkout/);
});

it("uses exact currency units and does not confuse refund approval with completed funds", () => {
  assert.equal(waffoMoney({ amount: 125, currency: "USD" }), "1.25");
  assert.equal(waffoMoney({ amount: 125, currency: "JPY" }), "125");
  assert.equal(matchesWaffoMoney("1.2500", { amount: 125, currency: "USD" }), true);
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const settings = parseWaffoCheckoutSettings({ enabled: true, mode: "test", accountId: `MER_${"m".repeat(22)}`, apiKey: keys.privateKey, storeId: `STO_${"s".repeat(22)}`, taxCategory: "saas" });
  const driver = createWaffoDriver(settings);
  const payment = `PAY_${"p".repeat(22)}`, ticket = `TKT_${"t".repeat(22)}`;
  const expected = { chargeId: payment, amount: 50, currency: "USD", mode: "test" as const, refundId: "local-refund" };
  const remote = { ticket: { id: ticket, status: "approved", subjectId: payment, refundTicketMerchantExternalId: "local-refund", versionData: { requestedAmount: { amount: "0.50", currency: "USD" } } } };
  assert.deepEqual(driver.normalizeRefund(remote, expected), { id: ticket, status: "pending" });
  assert.deepEqual(driver.normalizeRefund({ ticket: { id: ticket, status: "processing", subjectId: payment, refundTicketMerchantExternalId: "local-refund" } }, expected), { id: ticket, status: "pending" });
  assert.throws(() => driver.normalizeRefund({ ticket: { ...remote.ticket, versionData: { requestedAmount: { amount: "0.60", currency: "USD" } } } }, expected), /Invalid Waffo refund/);
  for (const status of ["failed", "rejected", "succeeded", "cancelled"]) {
    assert.deepEqual(driver.normalizeRefund({ ticket: { ...remote.ticket, status } }, expected), { id: ticket, status: "pending" });
  }
  assert.throws(() => driver.normalizeRefund(remote, { ...expected, refundId: "different" }), /Invalid Waffo refund/);
});
