import type { CheckoutLine, Money } from "../contracts.ts";
import type { CheckoutExpectation } from "../checkout.ts";
import type { RefundExpectation } from "../refund.ts";
import { assertCheckoutLines, assertMoney } from "../contracts.ts";
export { verifyStripeWebhook } from "./stripe-webhook.ts";

export const stripeApiVersion = "2025-03-31.basil";
import { stripeCapabilities } from "../driver-capabilities.ts";
export { stripeCapabilities } from "../driver-capabilities.ts";

export class StripeRequestError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code: string | undefined) {
    super(`Stripe request failed (${status})`);
    this.name = "StripeRequestError";
    this.status = status;
    this.code = code;
  }
}

type StripeCheckoutInput = Readonly<{
  idempotencyKey: string;
  checkoutId: string;
  successUrl: string;
  cancelUrl: string;
  price: Readonly<{
    amount: Money;
    description: string;
    interval?: "month" | "year";
  }>;
  kind: "one_time" | "recurring";
  trialDays?: number;
  lineItems?: readonly CheckoutLine[];
  fixedCurrency?: string;
}>;

export function normalizeStripeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation): Readonly<{ id: string; url: string }> {
  const trialTotal = expected.kind === "recurring" && expected.trial && result.amount_total === 0;
  if (typeof result.id !== "string" || !result.id || typeof result.url !== "string" || result.livemode !== (expected.mode === "live") || result.status !== "open" ||
    result.mode !== (expected.kind === "recurring" ? "subscription" : "payment") || result.currency !== expected.amount.currency.toLowerCase() ||
    (result.amount_total !== expected.amount.amount && !trialTotal) || result.client_reference_id !== expected.checkoutId ||
    !result.metadata || typeof result.metadata !== "object" || !("checkout_id" in result.metadata) || result.metadata.checkout_id !== expected.checkoutId ||
    result.success_url !== expected.successUrl || result.cancel_url !== expected.cancelUrl) throw new Error("Invalid provider checkout response");
  return { id: result.id, url: result.url };
}

export function normalizeStripeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation): Readonly<{ id: string; status: "pending" | "succeeded" | "failed" }> {
  if (typeof result.id !== "string" || !result.id || result.charge !== expected.chargeId || result.amount !== expected.amount ||
    result.currency !== expected.currency.toLowerCase() || (result.livemode !== undefined && result.livemode !== (expected.mode === "live")) ||
    !["pending", "requires_action", "succeeded", "failed", "canceled"].includes(String(result.status))) throw new Error("Invalid provider refund response");
  return { id: result.id, status: result.status === "succeeded" ? "succeeded" : result.status === "failed" || result.status === "canceled" ? "failed" : "pending" };
}

export function createStripeDriver(input: Readonly<{ apiKey: string; fetch?: typeof fetch; timeoutMs?: number }>) {
  if (!input.apiKey || /[\r\n]/.test(input.apiKey)) throw new TypeError("Invalid Stripe API key");
  const timeoutMs = input.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new TypeError("Invalid Stripe timeout");
  const request = async (method: "GET" | "POST" | "DELETE", path: string, body?: URLSearchParams, idempotencyKey?: string) => {
    const headers = new Headers({ authorization: `Bearer ${input.apiKey}`, "stripe-version": stripeApiVersion });
    if (body) headers.set("content-type", "application/x-www-form-urlencoded");
    if (idempotencyKey && method === "POST") headers.set("idempotency-key", idempotencyKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await (input.fetch ?? fetch)(`https://api.stripe.com/v1/${path}`, {
        method, headers, signal: controller.signal, ...(body ? { body } : {}),
      });
      const value: unknown = await response.json();
      if (!response.ok) {
        const error = value && typeof value === "object" && "error" in value ? value.error : undefined;
        const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
        throw new StripeRequestError(response.status, code);
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Stripe API response");
      return value as Readonly<Record<string, unknown>>;
    } finally {
      clearTimeout(timer);
    }
  };
  function listRefunds(chargeId: string, startingAfter?: string) {
    const query = new URLSearchParams({ charge: chargeId, limit: "100" });
    if (startingAfter) query.set("starting_after", startingAfter);
    return request("GET", `refunds?${query}`);
  }
  return Object.freeze({
    key: "stripe" as const,
    capabilities: stripeCapabilities,
    normalizeCheckout: normalizeStripeCheckout,
    normalizeRefund: normalizeStripeRefund,
    getAccount() { return request("GET", "account"); },
    async createCheckout(checkout: StripeCheckoutInput) {
      if (!checkout.checkoutId || !checkout.idempotencyKey) throw new TypeError("Invalid Stripe checkout identity");
      const body = new URLSearchParams({
        mode: checkout.kind === "recurring" ? "subscription" : "payment",
        success_url: checkout.successUrl,
        cancel_url: checkout.cancelUrl,
        client_reference_id: checkout.checkoutId,
        "metadata[checkout_id]": checkout.checkoutId,
        "line_items[0][quantity]": "1",
      });
      if (checkout.fixedCurrency !== undefined) {
        if (!/^[A-Z]{3}$/.test(checkout.fixedCurrency)) throw new TypeError("Invalid Stripe checkout currency");
        body.set("currency", checkout.fixedCurrency.toLowerCase());
        body.set("adaptive_pricing[enabled]", "false");
      }
      if (checkout.lineItems !== undefined) {
        if (checkout.kind !== "one_time") throw new TypeError("Invalid Stripe checkout line items");
        assertMoney(checkout.price.amount);
        assertCheckoutLines(checkout.lineItems, checkout.price.amount);
        const currency = checkout.price.amount.currency.toLowerCase();
        checkout.lineItems.forEach((line, index) => {
          body.set(`line_items[${index}][quantity]`, String(line.quantity));
          body.set(`line_items[${index}][price_data][currency]`, currency);
          body.set(`line_items[${index}][price_data][unit_amount]`, String(line.unitAmount));
          body.set(`line_items[${index}][price_data][product_data][name]`, line.name);
        });
      } else {
        assertMoney(checkout.price.amount);
        if (!checkout.price.description.trim()) throw new TypeError("Invalid Stripe product description");
        body.set("line_items[0][price_data][currency]", checkout.price.amount.currency.toLowerCase());
        body.set("line_items[0][price_data][unit_amount]", String(checkout.price.amount.amount));
        body.set("line_items[0][price_data][product_data][name]", checkout.price.description);
        if (checkout.kind === "recurring") {
          if (!checkout.price.interval) throw new TypeError("Recurring price interval is required");
          body.set("line_items[0][price_data][recurring][interval]", checkout.price.interval);
        } else if (checkout.price.interval) throw new TypeError("One-time prices cannot recur");
      }
      if (checkout.trialDays !== undefined) {
        if (checkout.kind !== "recurring" || !Number.isSafeInteger(checkout.trialDays) || checkout.trialDays < 1 || checkout.trialDays > 730) {
          throw new TypeError("Invalid Stripe trial");
        }
        body.set("subscription_data[trial_period_days]", String(checkout.trialDays));
      }
      if (checkout.kind === "recurring") body.set("subscription_data[metadata][checkout_id]", checkout.checkoutId);
      else body.set("payment_intent_data[metadata][checkout_id]", checkout.checkoutId);
      return request("POST", "checkout/sessions", body, checkout.idempotencyKey);
    },
    getCheckout(id: string) { return request("GET", `checkout/sessions/${encodeURIComponent(id)}`); },
    listCheckoutSessionsForPaymentIntent(id: string) {
      const query = new URLSearchParams({ payment_intent: id, limit: "2" });
      return request("GET", `checkout/sessions?${query}`);
    },
    listCheckoutSessionsForSubscription(id: string) {
      const query = new URLSearchParams({ subscription: id, limit: "2" });
      return request("GET", `checkout/sessions?${query}`);
    },
    listCheckoutSessions(createdFrom: number, createdUntil: number, startingAfter?: string) {
      const query = new URLSearchParams({ "created[gte]": String(createdFrom), "created[lte]": String(createdUntil), limit: "100" });
      if (startingAfter) query.set("starting_after", startingAfter);
      return request("GET", `checkout/sessions?${query}`);
    },
    getPaymentIntent(id: string) { return request("GET", `payment_intents/${encodeURIComponent(id)}`); },
    getCharge(id: string) { return request("GET", `charges/${encodeURIComponent(id)}`); },
    listCharges(paymentIntent: string, startingAfter?: string) {
      const query = new URLSearchParams({ payment_intent: paymentIntent, limit: "100" });
      if (startingAfter) query.set("starting_after", startingAfter);
      return request("GET", `charges?${query}`);
    },
    getRefund(id: string) { return request("GET", `refunds/${encodeURIComponent(id)}`); },
    listRefunds,
    async findRefundInHistory(chargeId: string, refundId: string) {
      let cursor: string | undefined;
      let found: Readonly<Record<string, unknown>> | undefined;
      for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
        const page = await listRefunds(chargeId, cursor);
        if (typeof page.has_more !== "boolean" || !Array.isArray(page.data) || (page.has_more && !page.data.length)) throw new Error("Invalid refund page");
        for (const raw of page.data) {
          if (!raw || typeof raw.id !== "string" || !raw.id || raw.id === cursor) throw new Error("Invalid provider refund");
          if (raw.metadata?.refund_id !== refundId) continue;
          if (found) throw new Error("Multiple matching provider refunds");
          found = raw;
        }
        if (!page.has_more) {
          if (!found) throw new Error("Provider refund not found");
          return found;
        }
        cursor = page.data[page.data.length - 1].id;
      }
      throw new Error("Refund history requires reconciliation");
    },
    getInvoice(id: string) { return request("GET", `invoices/${encodeURIComponent(id)}`); },
    listInvoices(subscriptionId: string, startingAfter?: string) {
      const query = new URLSearchParams({ subscription: subscriptionId, limit: "20" });
      if (startingAfter) query.set("starting_after", startingAfter);
      return request("GET", `invoices?${query}`);
    },
    getInvoicePayment(id: string) { return request("GET", `invoice_payments/${encodeURIComponent(id)}`); },
    listInvoicePayments(invoiceId: string, startingAfter?: string) {
      const query = new URLSearchParams({ invoice: invoiceId, limit: "100" });
      if (startingAfter) query.set("starting_after", startingAfter);
      return request("GET", `invoice_payments?${query}`);
    },
    getSubscription(id: string) { return request("GET", `subscriptions/${encodeURIComponent(id)}`); },
    createRefund(refund: Readonly<{ chargeId: string; amount?: number; idempotencyKey: string; refundId?: string }>) {
      if (!refund.chargeId || !refund.idempotencyKey || (refund.amount !== undefined && (!Number.isSafeInteger(refund.amount) || refund.amount < 1))) {
        throw new TypeError("Invalid Stripe refund");
      }
      const body = new URLSearchParams({ charge: refund.chargeId });
      if (refund.amount !== undefined) body.set("amount", String(refund.amount));
      if (refund.refundId) body.set("metadata[refund_id]", refund.refundId);
      return request("POST", "refunds", body, refund.idempotencyKey);
    },
    cancelSubscription(subscription: Readonly<{ id: string; when: "now" | "period_end"; idempotencyKey: string }>) {
      if (!subscription.id || !subscription.idempotencyKey) throw new TypeError("Invalid Stripe subscription");
      const path = `subscriptions/${encodeURIComponent(subscription.id)}`;
      return subscription.when === "now" ? request("DELETE", path) :
        request("POST", path, new URLSearchParams({ cancel_at_period_end: "true" }), subscription.idempotencyKey);
    },
  });
}
