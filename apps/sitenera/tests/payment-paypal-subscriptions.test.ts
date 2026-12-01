import assert from "node:assert/strict";
import { it } from "node:test";
import { createPayPalClient } from "@service/common/payment/drivers/paypal-client.ts";
import { createPayPalSubscription, normalizePayPalSubscription, validatePayPalPlan, cancelPayPalSubscription } from "@service/common/payment/drivers/paypal-subscriptions.ts";

it("creates a recurring PayPal subscription with a free trial and unique stable request IDs", async () => {
  const requests: Array<{ path: string; id: string | null; body: Record<string, unknown> }> = [];
  const client = createPayPalClient({ clientId: "client", clientSecret: "secret", mode: "test", fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
    const body = JSON.parse(String(init?.body)), id = new Headers(init?.headers).get("paypal-request-id");
    requests.push({ path, id, body });
    if (path === "/v1/catalogs/products") return Response.json(body);
    if (path === "/v1/billing/plans") return Response.json({ ...body, id: "P-123ABC" });
    if (path === "/v1/billing/subscriptions") return Response.json({ id: "I-123ABC", plan_id: body.plan_id, custom_id: body.custom_id, status: "APPROVAL_PENDING", links: [{ rel: "approve", method: "GET", href: "https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=123" }] });
    if (path.endsWith("/cancel")) return new Response(null, { status: 204 });
    throw new Error("Unexpected PayPal request");
  } });
  const input = { checkoutId: "checkout", idempotencyKey: "operation", successUrl: "https://shop.example/return", cancelUrl: "https://shop.example/cancel", price: { amount: { amount: 1200, currency: "USD" }, description: "Plan", interval: "month" as const }, trialDays: 14 };
  const result = await createPayPalSubscription(client, input);
  const normalized = normalizePayPalSubscription(result, { checkoutId: "checkout", mode: "test", kind: "recurring", amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: input.cancelUrl }, "test");
  assert.equal(normalized.id, "I-123ABC");
  assert.equal(new Set(requests.map((request) => request.id)).size, 3);
  assert.ok(requests.every((request) => request.id && request.id.length <= 38));
  const cycles = requests[1]?.body.billing_cycles as Array<Record<string, unknown>>;
  assert.deepEqual(cycles[0], { frequency: { interval_unit: "DAY", interval_count: 14 }, tenure_type: "TRIAL", sequence: 1, total_cycles: 1 });
  assert.deepEqual(cycles[1]?.pricing_scheme, { fixed_price: { currency_code: "USD", value: "12.00" } });
  assert.equal(requests[2]?.body.custom_id, "checkout");
  await cancelPayPalSubscription(client, "I-123ABC");
  assert.equal(requests[3]?.id, null);
  assert.throws(() => normalizePayPalSubscription({ ...result, links: [{ rel: "approve", method: "GET", href: "https://evil.example/x" }] }, { checkoutId: "checkout", mode: "test", kind: "recurring", amount: input.price.amount, trial: true, successUrl: input.successUrl, cancelUrl: input.cancelUrl }, "test"), /Invalid PayPal approval link/);
});

it("rejects altered pricing, paid trials and unexpected tax", () => {
  const expected = { productId: "PROD-123", amount: { amount: 1000, currency: "USD" }, interval: "year" as const, trialDays: 7 };
  const trial = { tenure_type: "TRIAL", sequence: 1, total_cycles: 1, frequency: { interval_unit: "DAY", interval_count: 7 } };
  const regular = { tenure_type: "REGULAR", sequence: 2, total_cycles: 0, frequency: { interval_unit: "YEAR", interval_count: 1 }, pricing_scheme: { fixed_price: { currency_code: "USD", value: "10.00" } } };
  const plan = { product_id: "PROD-123", billing_cycles: [trial, regular], payment_preferences: { auto_bill_outstanding: false } };
  assert.doesNotThrow(() => validatePayPalPlan(plan, expected));
  assert.throws(() => validatePayPalPlan({ ...plan, taxes: { percentage: "5", inclusive: false } }, expected), /plan mismatch/);
  assert.throws(() => validatePayPalPlan({ ...plan, billing_cycles: [{ ...trial, pricing_scheme: { fixed_price: { currency_code: "USD", value: "1.00" } } }, regular] }, expected), /trial mismatch/);
  assert.throws(() => validatePayPalPlan({ ...plan, billing_cycles: [trial, { ...regular, total_cycles: 12 }] }, expected), /plan mismatch/);
});
