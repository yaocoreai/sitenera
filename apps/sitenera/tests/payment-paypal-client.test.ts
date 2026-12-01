import assert from "node:assert/strict";
import { it } from "node:test";
import { createPayPalClient, PayPalRequestError } from "@service/common/payment/drivers/paypal-client.ts";

it("requires a valid account, environment, credentials and webhook for new checkouts", async () => {
  const { parsePayPalSourceSettings, parsePayPalCheckoutSettings } = await import("@service/common/payment/drivers/paypal-config.ts");
  const config = { enabled: true, mode: "test", accountId: "client", merchantId: "MERCHANT1", apiKey: "secret", webhookId: "WH-123" };
  assert.equal(parsePayPalCheckoutSettings(config).enabled, true);
  assert.equal(parsePayPalSourceSettings({ ...config, enabled: false }).accountId, "client");
  assert.throws(() => parsePayPalCheckoutSettings({ ...config, webhookId: "" }), /not configured/);
  assert.throws(() => parsePayPalSourceSettings({ ...config, accountId: "client:bad" }), /configuration changed/);
  assert.throws(() => parsePayPalSourceSettings({ ...config, mode: "other" }), /configuration changed/);
});

it("authenticates once, restricts the API host, and preserves the request ID", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    calls.push({ url: String(url), init: init! });
    if (String(url).endsWith("/v1/oauth2/token")) return Response.json({ access_token: "token", expires_in: 3600 });
    return Response.json({ id: "order" });
  } });
  await Promise.all([client.request({ method: "POST", path: "/v2/checkout/orders", body: { intent: "CAPTURE" }, idempotencyKey: "operation-id" }), client.request({ method: "GET", path: "/v2/checkout/orders/order" })]);
  assert.deepEqual(await client.getAccount(), { id: "client" });
  assert.equal(calls.filter((call) => call.url.endsWith("/v1/oauth2/token")).length, 1);
  assert.ok(calls.every((call) => call.url.startsWith("https://api-m.sandbox.paypal.com/")));
  const order = calls.find((call) => call.url.endsWith("/v2/checkout/orders"))!;
  assert.equal(new Headers(order.init.headers).get("paypal-request-id"), "operation-id");
  await assert.rejects(() => client.request({ method: "GET", path: "https://example.com/v1/a" }), /Invalid PayPal API path/);
  await assert.rejects(() => client.request({ method: "POST", path: "/v2/checkout/orders", idempotencyKey: "x".repeat(39) }), /Invalid PayPal request ID/);
});

it("does not expose response content or credentials in provider errors", async () => {
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "live", fetch: async () => Response.json({ detail: "sensitive" }, { status: 401 }) });
  await assert.rejects(() => client.request({ method: "GET", path: "/v1/billing/plans" }), (error: unknown) => error instanceof PayPalRequestError && error.status === 401 && !error.message.includes("sensitive") && !error.message.includes("secret"));
});

it("verifies webhook signatures with the configured PayPal webhook ID", async () => {
  const { verifyPayPalWebhook } = await import("@service/common/payment/drivers/paypal-webhook.ts");
  let verified: Record<string, unknown> | undefined;
  let result = "SUCCESS";
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    if (String(url).endsWith("/v1/oauth2/token")) return Response.json({ access_token: "token", expires_in: 3600 });
    verified = JSON.parse(String(init?.body));
    return Response.json({ verification_status: result });
  } });
  const headers = new Headers({ "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "transmission", "paypal-transmission-sig": "signature", "paypal-transmission-time": "2026-01-01T00:00:00Z" });
  const input = { client, headers, webhookId: "WH-123", body: new TextEncoder().encode('{"id":"event","event_type":"PAYMENT.CAPTURE.COMPLETED"}') };
  assert.equal((await verifyPayPalWebhook(input)).id, "event");
  assert.equal(verified?.webhook_id, "WH-123");
  assert.deepEqual(verified?.webhook_event, { id: "event", event_type: "PAYMENT.CAPTURE.COMPLETED" });
  result = "FAILURE";
  await assert.rejects(() => verifyPayPalWebhook(input), /Invalid PayPal webhook signature/);
  await assert.rejects(() => verifyPayPalWebhook({ ...input, headers: new Headers() }), /Invalid PayPal webhook headers/);
});

it("formats minor units without floating point and derives stable distinct request IDs", async () => {
  const { paypalMoney, paypalRequestId, matchesPayPalMoney } = await import("@service/common/payment/drivers/paypal-money.ts");
  assert.deepEqual(paypalMoney({ amount: 125, currency: "USD" }), { currency_code: "USD", value: "1.25" });
  assert.deepEqual(paypalMoney({ amount: 123, currency: "JPY" }), { currency_code: "JPY", value: "123" });
  assert.deepEqual(paypalMoney({ amount: 1200, currency: "TWD" }), { currency_code: "TWD", value: "12" });
  assert.throws(() => paypalMoney({ amount: 1201, currency: "TWD" }), /fractional/);
  assert.throws(() => paypalMoney({ amount: 100, currency: "KWD" }), /Unsupported/);
  assert.equal(matchesPayPalMoney({ currency_code: "USD", value: "1.2500" }, { amount: 125, currency: "USD" }), true);
  assert.equal(matchesPayPalMoney({ currency_code: "USD", value: "1.2501" }, { amount: 125, currency: "USD" }), false);
  assert.equal(matchesPayPalMoney({ currency_code: "EUR", value: "1.25" }, { amount: 125, currency: "USD" }), false);
  const first = await paypalRequestId("operation", "order");
  assert.equal(first.length, 32);
  assert.equal(first, await paypalRequestId("operation", "order"));
  assert.notEqual(first, await paypalRequestId("operation", "capture"));
});

it("creates an order, validates its merchant and approval URL, and captures with a different request ID", async () => {
  const { createPayPalOrder, normalizePayPalOrder, capturePayPalOrder } = await import("@service/common/payment/drivers/paypal-orders.ts");
  const calls: Array<{ path: string; headers: Headers; body: Record<string, unknown> }> = [];
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
    calls.push({ path, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return Response.json({ id: "ORDER1" });
  } });
  const input = { checkoutId: "checkout", merchantId: "MERCHANT1", amount: { amount: 125, currency: "USD" }, description: "Purchase", returnUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel", idempotencyKey: "operation" };
  await createPayPalOrder(client, input);
  await capturePayPalOrder(client, { orderId: "ORDER1", idempotencyKey: "operation" });
  assert.notEqual(calls[0]?.headers.get("paypal-request-id"), calls[1]?.headers.get("paypal-request-id"));
  assert.equal(calls[0]?.headers.get("prefer"), "return=representation");
  assert.deepEqual(calls[0]?.body.purchase_units, [{ reference_id: "checkout", custom_id: "checkout", description: "Purchase", payee: { merchant_id: "MERCHANT1" }, amount: { currency_code: "USD", value: "1.25" } }]);
  const order = { id: "ORDER1", status: "PAYER_ACTION_REQUIRED", purchase_units: [{ reference_id: "checkout", custom_id: "checkout", payee: { merchant_id: "MERCHANT1" }, amount: { currency_code: "USD", value: "1.25" } }], links: [{ rel: "payer-action", href: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1" }] };
  assert.equal(normalizePayPalOrder(order, { ...input, mode: "test" }).id, "ORDER1");
  assert.throws(() => normalizePayPalOrder({ ...order, links: [{ rel: "payer-action", href: "https://paypal.com.attacker.test/" }] }, { ...input, mode: "test" }), /Invalid/);
  assert.throws(() => normalizePayPalOrder(order, { ...input, merchantId: "OTHER", mode: "test" }), /Invalid/);
});

it("submits refunds with a stable request ID and validates the returned amount and status", async () => {
  const { refundPayPalCapture, normalizePayPalRefund } = await import("@service/common/payment/drivers/paypal-refunds.ts");
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    if (String(url).endsWith("/v1/oauth2/token")) return Response.json({ access_token: "token", expires_in: 3600 });
    requests.push({ url: String(url), init: init! });
    return Response.json({ id: "REFUND1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } });
  } });
  const input = { captureId: "CAPTURE1", amount: { amount: 125, currency: "USD" }, idempotencyKey: "refund-operation" };
  const refund = await refundPayPalCapture(client, input);
  await refundPayPalCapture(client, input);
  assert.equal(requests[0]?.url, "https://api-m.sandbox.paypal.com/v2/payments/captures/CAPTURE1/refund");
  assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), { amount: { currency_code: "USD", value: "1.25" } });
  assert.equal(new Headers(requests[0]?.init.headers).get("paypal-request-id"), new Headers(requests[1]?.init.headers).get("paypal-request-id"));
  assert.deepEqual(normalizePayPalRefund(refund, input.amount), { id: "REFUND1", status: "succeeded" });
  assert.equal(normalizePayPalRefund({ ...refund, status: "PENDING" }, input.amount).status, "pending");
  assert.throws(() => normalizePayPalRefund({ ...refund, amount: { currency_code: "USD", value: "9.99" } }, input.amount), /Invalid/);
  assert.throws(() => normalizePayPalRefund({ ...refund, status: "UNKNOWN" }, input.amount), /Invalid/);
  await assert.rejects(() => refundPayPalCapture(client, { ...input, captureId: "../../../bad" }), /Invalid/);
});

it("requires a matching completed capture rather than treating a completed order as paid", async () => {
  const { normalizePayPalCapture } = await import("@service/common/payment/drivers/paypal-orders.ts");
  const expected = { orderId: "ORDER1", checkoutId: "checkout", merchantId: "MERCHANT1", amount: { amount: 125, currency: "USD" } };
  const capture = { id: "CAPTURE1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } };
  const unit = { reference_id: "checkout", custom_id: "checkout", payee: { merchant_id: "MERCHANT1" }, payments: { captures: [capture] } };
  const order = { id: "ORDER1", status: "COMPLETED", purchase_units: [unit] };
  assert.deepEqual(normalizePayPalCapture(order, expected), { id: "CAPTURE1", status: "succeeded" });
  assert.equal(normalizePayPalCapture({ ...order, purchase_units: [{ ...unit, payments: { captures: [{ ...capture, status: "PENDING" }] } }] }, expected).status, "pending");
  assert.throws(() => normalizePayPalCapture({ ...order, purchase_units: [{ ...unit, payments: { captures: [] } }] }, expected), /Invalid/);
  assert.throws(() => normalizePayPalCapture(order, { ...expected, merchantId: "OTHER" }), /Invalid/);
  assert.throws(() => normalizePayPalCapture(order, { ...expected, amount: { amount: 126, currency: "USD" } }), /Invalid/);
});

it("retrieves order and refund state for reconciliation without accepting arbitrary paths", async () => {
  const { getPayPalOrder } = await import("@service/common/payment/drivers/paypal-orders.ts");
  const { getPayPalRefund } = await import("@service/common/payment/drivers/paypal-refunds.ts");
  const paths: string[] = [];
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
    assert.equal(init?.method, "GET"); paths.push(path); return Response.json({ id: "ok" });
  } });
  await getPayPalOrder(client, "ORDER1");
  await getPayPalRefund(client, "REFUND1");
  assert.deepEqual(paths, ["/v2/checkout/orders/ORDER1", "/v2/payments/refunds/REFUND1"]);
  await assert.rejects(() => getPayPalOrder(client, "../../../other"), /Invalid/);
  await assert.rejects(() => getPayPalRefund(client, "a/b"), /Invalid/);
});

it("connects the PayPal one-time checkout and refund helpers to the payment driver contract", async () => {
  const { createPayPalDriver } = await import("@service/common/payment/drivers/paypal.ts");
  const settings = { accountId: "client", apiKey: "secret", mode: "test" as const, options: { merchantId: "MERCHANT1" } };
  const driver = createPayPalDriver(settings, { fetch: async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
    if (path === "/v2/checkout/orders") return Response.json({ id: "ORDER1", status: "CREATED", purchase_units: [{ reference_id: "checkout", custom_id: "checkout", payee: { merchant_id: "MERCHANT1" }, amount: { currency_code: "USD", value: "1.25" } }], links: [{ rel: "approve", href: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1" }] });
    if (path === "/v2/payments/captures/CAPTURE1/refund") return Response.json({ id: "REFUND1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.25" } });
    throw new Error("unexpected request");
  } });
  assert.deepEqual(await driver.getAccount(), { id: "client" });
  const checkout = { checkoutId: "checkout", idempotencyKey: "operation", kind: "one_time" as const, successUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel", price: { amount: { amount: 125, currency: "USD" }, description: "Purchase" } };
  const result = await driver.createCheckout(checkout);
  assert.equal(driver.normalizeCheckout(result, { ...checkout, mode: "test", amount: checkout.price.amount, trial: false }).id, "ORDER1");
  const refund = await driver.createRefund({ chargeId: "CAPTURE1", amount: 125, currency: "USD", idempotencyKey: "refund" });
  assert.deepEqual(driver.normalizeRefund(refund, { chargeId: "CAPTURE1", amount: 125, currency: "USD", mode: "test" }), { id: "REFUND1", status: "succeeded" });
  await assert.rejects(() => driver.createCheckout({ ...checkout, kind: "recurring" }), /Invalid PayPal subscription/);
  assert.throws(() => driver.normalizeRefund(refund, { chargeId: "CAPTURE1", amount: 125, currency: "USD", mode: "live" }), /Invalid/);
});
