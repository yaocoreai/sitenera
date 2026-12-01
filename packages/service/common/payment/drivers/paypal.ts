import type { CheckoutExpectation } from "../checkout.ts";
import type { RefundExpectation } from "../refund.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createPayPalClient } from "./paypal-client.ts";
import { capturePayPalOrder, createPayPalOrder, getPayPalOrder, normalizePayPalOrder } from "./paypal-orders.ts";
import { getPayPalRefund, normalizePayPalRefund, refundPayPalCapture } from "./paypal-refunds.ts";
import { getPayPalSale, getPayPalSaleRefund, normalizePayPalSaleRefund, refundPayPalSale } from "./paypal-sale.ts";
import { cancelPayPalSubscription, createPayPalSubscription, getPayPalPlan, getPayPalSubscription, normalizePayPalSubscription } from "./paypal-subscriptions.ts";

export function createPayPalDriver(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  const merchantId = settings.options?.merchantId;
  if (typeof merchantId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(merchantId)) throw new TypeError("Invalid PayPal merchant ID");
  const client = createPayPalClient({ clientId: settings.accountId, clientSecret: settings.apiKey, mode: settings.mode, ...options });
  return Object.freeze({
    getAccount: client.getAccount,
    async createCheckout(input: Readonly<{ checkoutId: string; idempotencyKey: string; successUrl: string; cancelUrl: string; kind: "one_time" | "recurring"; price: Readonly<{ amount: { amount: number; currency: string }; description: string; interval?: "month" | "year" }>; trialDays?: number }>) {
      if (input.kind === "recurring") return createPayPalSubscription(client, input);
      return createPayPalOrder(client, { checkoutId: input.checkoutId, merchantId, amount: input.price.amount, description: input.price.description,
        returnUrl: input.successUrl, cancelUrl: input.cancelUrl, idempotencyKey: input.idempotencyKey });
    },
    normalizeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation) {
      if (expected.kind === "recurring") return normalizePayPalSubscription(result, expected, settings.mode);
      if (expected.mode !== settings.mode || expected.trial) throw new Error("Invalid PayPal checkout response");
      return normalizePayPalOrder(result, { checkoutId: expected.checkoutId, merchantId, amount: expected.amount, mode: expected.mode });
    },
    createRefund(input: Readonly<{ chargeId: string; amount: number; currency: string; idempotencyKey: string }>) {
      if (input.chargeId.startsWith("sale:")) return refundPayPalSale(client, { saleId: input.chargeId.slice(5), amount: { amount: input.amount, currency: input.currency }, idempotencyKey: input.idempotencyKey });
      return refundPayPalCapture(client, { captureId: input.chargeId, amount: { amount: input.amount, currency: input.currency }, idempotencyKey: input.idempotencyKey });
    },
    normalizeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation) {
      if (expected.mode !== settings.mode) throw new Error("Invalid PayPal refund response");
      if (expected.chargeId.startsWith("sale:")) return normalizePayPalSaleRefund(result, { saleId: expected.chargeId.slice(5), amount: { amount: expected.amount, currency: expected.currency } });
      return normalizePayPalRefund(result, { amount: expected.amount, currency: expected.currency });
    },
    getOrder(orderId: string) { return getPayPalOrder(client, orderId); },
    captureOrder(input: Readonly<{ orderId: string; idempotencyKey: string }>) { return capturePayPalOrder(client, input); },
    getRefund(refundId: string, chargeId = "") { return chargeId.startsWith("sale:") ? getPayPalSaleRefund(client, refundId) : getPayPalRefund(client, refundId); },
    getSubscription(subscriptionId: string) { return getPayPalSubscription(client, subscriptionId); },
    getPlan(planId: string) { return getPayPalPlan(client, planId); },
    getSale(saleId: string) { return getPayPalSale(client, saleId); },
    listSubscriptionTransactions(subscriptionId: string, start: string, end: string) {
      if (!/^I-[A-Za-z0-9-]{1,62}$/.test(subscriptionId) || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) throw new TypeError("Invalid PayPal transaction range");
      return client.request({ method: "GET", path: `/v1/billing/subscriptions/${subscriptionId}/transactions?start_time=${encodeURIComponent(start)}&end_time=${encodeURIComponent(end)}` });
    },
    async cancelSubscription(input: Readonly<{ id: string }>) { return { ...await cancelPayPalSubscription(client, input.id) }; },
  });
}
