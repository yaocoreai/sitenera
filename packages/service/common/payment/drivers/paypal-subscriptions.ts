import type { CheckoutExpectation } from "../checkout.ts";
import type { Money } from "../contracts.ts";
import { matchesPayPalMoney, paypalMoney, paypalRequestId } from "./paypal-money.ts";
import type { createPayPalClient } from "./paypal-client.ts";

type Client = ReturnType<typeof createPayPalClient>;
type Input = Readonly<{ checkoutId: string; idempotencyKey: string; successUrl: string; cancelUrl: string; price: Readonly<{ amount: Money; description: string; interval?: "month" | "year" }>; trialDays?: number }>;
const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const id = (value: unknown, prefix: string): value is string => typeof value === "string" && new RegExp(`^${prefix}-[A-Z0-9]{1,64}$`).test(value);

export async function paypalSubscriptionProductId(checkoutId: string) {
  if (!/^[A-Za-z0-9_-]{1,36}$/.test(checkoutId)) throw new TypeError("Invalid PayPal checkout identity");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(checkoutId)));
  const hex = Array.from(digest.slice(0, 10), (value) => value.toString(16).padStart(2, "0")).join("");
  return `PROD-${BigInt(`0x${hex}`).toString(36).toUpperCase().padStart(17, "0")}`;
}

export async function createPayPalSubscription(client: Client, input: Input) {
  if (!input.price.description.trim() || input.price.description.length > 127 || (input.price.interval !== "month" && input.price.interval !== "year") ||
    (input.trialDays !== undefined && (!Number.isSafeInteger(input.trialDays) || input.trialDays < 1 || input.trialDays > 365))) throw new TypeError("Invalid PayPal subscription");
  const amount = paypalMoney(input.price.amount);
  const productId = await paypalSubscriptionProductId(input.checkoutId);
  const product = await client.request({ method: "POST", path: "/v1/catalogs/products", idempotencyKey: await paypalRequestId(input.idempotencyKey, "product"), representation: true,
    body: { id: productId, name: input.price.description, type: "SERVICE" } });
  if (product.id !== productId || product.name !== input.price.description || product.type !== "SERVICE") throw new Error("Invalid PayPal product response");
  const regular = { frequency: { interval_unit: input.price.interval === "month" ? "MONTH" : "YEAR", interval_count: 1 }, tenure_type: "REGULAR", sequence: input.trialDays ? 2 : 1, total_cycles: 0,
    pricing_scheme: { fixed_price: amount } };
  const trial = input.trialDays ? [{ frequency: { interval_unit: "DAY", interval_count: input.trialDays }, tenure_type: "TRIAL", sequence: 1, total_cycles: 1 }] : [];
  const plan = await client.request({ method: "POST", path: "/v1/billing/plans", idempotencyKey: await paypalRequestId(input.idempotencyKey, "plan"), representation: true,
    body: { product_id: product.id, name: input.price.description, status: "ACTIVE", billing_cycles: [...trial, regular], payment_preferences: { auto_bill_outstanding: false, payment_failure_threshold: 3 }, quantity_supported: false } });
  validatePayPalPlan(plan, { productId: product.id, amount: input.price.amount, interval: input.price.interval, trialDays: input.trialDays });
  if (!id(plan.id, "P") || plan.status !== "ACTIVE") throw new Error("Invalid PayPal plan response");
  const subscription = await client.request({ method: "POST", path: "/v1/billing/subscriptions", idempotencyKey: await paypalRequestId(input.idempotencyKey, "subscription"), representation: true,
    body: { plan_id: plan.id, custom_id: input.checkoutId, application_context: { shipping_preference: "NO_SHIPPING", user_action: "SUBSCRIBE_NOW", return_url: input.successUrl, cancel_url: input.cancelUrl } } });
  return { ...subscription, expected_plan: plan, expected_product_id: product.id };
}

export function validatePayPalPlan(plan: Readonly<Record<string, unknown>>, expected: Readonly<{ productId: string; amount: Money; interval: "month" | "year"; trialDays?: number }>) {
  const cycles = Array.isArray(plan.billing_cycles) ? plan.billing_cycles.map(obj) : [];
  const regular = cycles.find((cycle) => cycle.tenure_type === "REGULAR"), trial = cycles.find((cycle) => cycle.tenure_type === "TRIAL");
  const frequency = obj(regular?.frequency), scheme = obj(regular?.pricing_scheme), taxes = obj(plan.taxes), preferences = obj(plan.payment_preferences);
  if (plan.product_id !== expected.productId || cycles.length !== (expected.trialDays ? 2 : 1) || !regular || regular.sequence !== (expected.trialDays ? 2 : 1) || regular.total_cycles !== 0 ||
    frequency.interval_unit !== (expected.interval === "month" ? "MONTH" : "YEAR") || frequency.interval_count !== 1 || !matchesPayPalMoney(scheme.fixed_price, expected.amount) ||
    scheme.pricing_model != null || (Array.isArray(scheme.tiers) && scheme.tiers.length > 0) || plan.quantity_supported === true ||
    (taxes.percentage != null && !/^0+(?:\.0+)?$/.test(String(taxes.percentage))) || preferences.auto_bill_outstanding === true ||
    (preferences.setup_fee != null && !/^0+(?:\.0+)?$/.test(String(obj(preferences.setup_fee).value)))) throw new Error("PayPal plan mismatch");
  if (expected.trialDays) {
    const trialFrequency = obj(trial?.frequency), trialScheme = obj(trial?.pricing_scheme), trialPrice = obj(trialScheme.fixed_price);
    if (!trial || trial.sequence !== 1 || trial.total_cycles !== 1 || trialFrequency.interval_unit !== "DAY" || trialFrequency.interval_count !== expected.trialDays ||
      trialScheme.pricing_model != null || (Array.isArray(trialScheme.tiers) && trialScheme.tiers.length > 0) ||
      (trialPrice.value != null && (!/^0+(?:\.0+)?$/.test(String(trialPrice.value)) || trialPrice.currency_code !== expected.amount.currency))) throw new Error("PayPal trial mismatch");
  } else if (trial) throw new Error("PayPal trial mismatch");
}

export function normalizePayPalSubscription(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation, mode: "test" | "live") {
  const plan = obj(result.expected_plan), productId = result.expected_product_id;
  if (expected.kind !== "recurring" || expected.mode !== mode || !id(result.id, "I") || !id(result.plan_id, "P") || result.plan_id !== plan.id ||
    !id(productId, "PROD") || result.custom_id !== expected.checkoutId || result.status !== "APPROVAL_PENDING" || result.plan_overridden === true) throw new Error("Invalid PayPal subscription response");
  const links = Array.isArray(result.links) ? result.links.map(obj).filter((link) => link.rel === "approve" && link.method === "GET") : [];
  if (links.length !== 1 || typeof links[0]?.href !== "string") throw new Error("Invalid PayPal approval link");
  let url: URL;
  try { url = new URL(links[0].href); } catch { throw new Error("Invalid PayPal approval link"); }
  if (url.protocol !== "https:" || url.hostname !== (mode === "test" ? "www.sandbox.paypal.com" : "www.paypal.com") || url.username || url.password || url.port || url.hash) throw new Error("Invalid PayPal approval link");
  return { id: result.id, url: url.toString() };
}

export function getPayPalSubscription(client: Client, subscriptionId: string) {
  if (!id(subscriptionId, "I")) throw new TypeError("Invalid PayPal subscription identity");
  return client.request({ method: "GET", path: `/v1/billing/subscriptions/${subscriptionId}?fields=plan` });
}

export function getPayPalPlan(client: Client, planId: string) {
  if (!id(planId, "P")) throw new TypeError("Invalid PayPal plan identity");
  return client.request({ method: "GET", path: `/v1/billing/plans/${planId}` });
}

export function cancelPayPalSubscription(client: Client, subscriptionId: string) {
  if (!id(subscriptionId, "I")) throw new TypeError("Invalid PayPal subscription identity");
  return client.request({ method: "POST", path: `/v1/billing/subscriptions/${subscriptionId}/cancel`, body: { reason: "Customer requested cancellation" } });
}
