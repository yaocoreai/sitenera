import assert from "node:assert/strict";
import { it } from "node:test";
import { createZPayCheckoutId, parseZPayCheckoutSettings } from "@service/common/payment/drivers/zpay-config.ts";
import { createZPayDriver } from "@service/common/payment/drivers/zpay.ts";

it("creates a signed CNY checkout and verifies its merchant, callback, amount and return URL", async () => {
  const settings = parseZPayCheckoutSettings({ enabled: true, mode: "live", accountId: "12345", apiKey: "secret", channel: "alipay", webhookOrigin: "https://shop.example" });
  const calls: string[] = [];
  const driver = createZPayDriver(settings, { fetch: async (url) => { calls.push(String(url)); return Response.json({ code: 1, balance: "1.00" }); } });
  assert.equal((await driver.getAccount()).id, "12345");
  const id = createZPayCheckoutId();
  assert.match(id, /^[1-9]\d{31}$/);
  const successUrl = `https://shop.example/return?payment_checkout=${id}`;
  const order = await driver.createCheckout({ checkoutId: id, kind: "one_time", successUrl, price: { amount: { amount: 123, currency: "CNY" }, description: "Product" } });
  const expected = { checkoutId: id, mode: "live" as const, kind: "one_time" as const, amount: { amount: 123, currency: "CNY" }, trial: false, successUrl, cancelUrl: "https://shop.example/cancel" };
  assert.equal(driver.normalizeCheckout(order, expected).id, id);
  const url = new URL(order.url);
  assert.equal(url.searchParams.get("money"), "1.23");
  assert.equal(url.searchParams.get("return_url"), "https://shop.example/return");
  assert.equal(url.searchParams.get("notify_url"), "https://shop.example/_/public/payment/zpay-notify");
  assert.equal(order.url.includes("secret"), false);
  url.searchParams.set("money", "2.00");
  assert.throws(() => driver.normalizeCheckout({ ...order, url: url.toString() }, expected), /Invalid ZPAY/);
  await assert.rejects(() => driver.createCheckout({ checkoutId: id, kind: "one_time", successUrl: "https://shop.example/return?unexpected=1", price: { amount: { amount: 1, currency: "CNY" }, description: "Product" } }), /return URL/);
  assert.equal(calls.length, 1);
});

it("rejects invalid source configuration and hides transport errors containing secrets", async () => {
  assert.throws(() => parseZPayCheckoutSettings({ mode: "test", accountId: "123", apiKey: "secret", channel: "alipay", webhookOrigin: "https://shop.example" }), /not configured/);
  const settings = parseZPayCheckoutSettings({ mode: "live", accountId: "123", apiKey: "secret", channel: "wxpay", webhookOrigin: "https://shop.example" });
  const driver = createZPayDriver(settings, { fetch: async () => { throw new Error("secret URL"); } });
  await assert.rejects(() => driver.getAccount(), (error: unknown) => error instanceof Error && error.message === "ZPAY request failed");
});

it("preserves large numeric merchant and order identities from the provider JSON", async () => {
  const merchant = "20220715225121123456789", order = "12345678901234567890123456789012", trade = "20160806151343349021";
  const settings = parseZPayCheckoutSettings({ mode: "live", accountId: merchant, apiKey: "secret", channel: "wxpay", webhookOrigin: "https://shop.example" });
  const driver = createZPayDriver(settings, { fetch: async () => new Response(`{"code":1,"pid":${merchant},"out_trade_no":${order},"trade_no":${trade},"status":1,"money":"1.00"}`) });
  const result = await driver.getOrder(order);
  assert.equal(result.pid, merchant);
  assert.equal(result.out_trade_no, order);
  assert.equal(result.trade_no, trade);
  assert.equal(result.status, 1);
});
