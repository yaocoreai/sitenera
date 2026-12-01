import type { CheckoutExpectation } from "../checkout.ts";
import type { RefundExpectation } from "../refund.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createCreemClient } from "./creem-client.ts";

type Purchase = Readonly<{ checkoutId: string; idempotencyKey: string; successUrl: string; kind: "one_time" | "recurring"; price: Readonly<{ amount: { amount: number; currency: string }; description: string; interval?: "month" | "year" }>; trialDays?: number }>;
const entityId = (value: unknown) => typeof value === "string" ? value : value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).id : undefined;
const environment = (mode: "test" | "live") => mode === "live" ? "prod" : "test";

export function createCreemDriver(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  const category = settings.options?.taxCategory;
  if (category !== "saas" && category !== "digital-goods-service" && category !== "ebooks") throw new TypeError("Invalid Creem tax category");
  const client = createCreemClient(settings, options);
  return Object.freeze({
    getAccount: client.getAccount,
    async createCheckout(input: Purchase) {
      const { amount, description, interval } = input.price;
      if ((amount.currency !== "USD" && amount.currency !== "EUR") || !Number.isSafeInteger(amount.amount) || amount.amount < 100 || !description.trim() ||
        (input.kind === "recurring" && interval !== "month" && interval !== "year")) throw new TypeError("Invalid Creem checkout");
      const product = await client.createProduct({ name: description, description, price: amount.amount, currency: amount.currency,
        billing_type: input.kind === "one_time" ? "onetime" : "recurring", tax_mode: "inclusive", tax_category: category,
        ...(input.kind === "recurring" ? { billing_period: interval === "month" ? "every-month" : "every-year", ...(input.trialDays ? { trial_period_days: input.trialDays } : {}) } : {}) }, `${input.idempotencyKey}-product`);
      if (typeof product.id !== "string" || !/^prod_[A-Za-z0-9]+$/.test(product.id) || product.mode !== environment(settings.mode) || product.price !== amount.amount || product.currency !== amount.currency ||
        product.billing_type !== (input.kind === "one_time" ? "onetime" : "recurring") || product.tax_mode !== "inclusive" || product.tax_category !== category ||
        (input.kind === "recurring" && (product.billing_period !== (interval === "month" ? "every-month" : "every-year") || (product.trial_period_days ?? null) !== (input.trialDays ?? null) || (product.trial_price ?? 0) !== 0))) throw new Error("Invalid Creem product response");
      const checkout = await client.createCheckout({ product_id: product.id, request_id: input.checkoutId, success_url: input.successUrl, metadata: { checkout_id: input.checkoutId } });
      return { checkout, product };
    },
    normalizeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation) {
      const checkout = result.checkout && typeof result.checkout === "object" && !Array.isArray(result.checkout) ? result.checkout as Record<string, unknown> : {};
      const product = result.product && typeof result.product === "object" && !Array.isArray(result.product) ? result.product as Record<string, unknown> : {};
      let url: URL;
      try { url = new URL(String(checkout.checkout_url)); } catch { throw new Error("Invalid Creem checkout response"); }
      if (expected.mode !== settings.mode || typeof checkout.id !== "string" || !/^ch(?:k)?_[A-Za-z0-9]+$/.test(checkout.id) || typeof product.id !== "string" || !/^prod_[A-Za-z0-9]+$/.test(product.id) || checkout.mode !== environment(settings.mode) || checkout.status !== "pending" ||
        checkout.request_id !== expected.checkoutId || entityId(checkout.product) !== product.id || checkout.success_url !== expected.successUrl ||
        product.price !== expected.amount.amount || product.currency !== expected.amount.currency || product.billing_type !== (expected.kind === "one_time" ? "onetime" : "recurring") ||
        Boolean(product.trial_period_days) !== expected.trial || url.protocol !== "https:" || url.hostname !== "checkout.creem.io" || url.username || url.password || url.port) throw new Error("Invalid Creem checkout response");
      return { id: checkout.id, url: url.toString() };
    },
    async createRefund(input: Readonly<{ chargeId: string; amount: number; currency: string }>) {
      const transaction = await client.getTransaction(input.chargeId);
      if (transaction.id !== input.chargeId || transaction.mode !== environment(settings.mode) || transaction.status !== "paid" ||
        transaction.amount_paid !== input.amount || transaction.currency !== input.currency || (transaction.refunded_amount ?? 0) !== 0) throw new Error("Creem transaction cannot be refunded in full");
      const result = await client.refundTransaction(input.chargeId);
      return { ...result, requestedCharge: input.chargeId, requestedAmount: input.amount, requestedCurrency: input.currency };
    },
    normalizeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation) {
      const statuses = { pending: "pending", requiresAction: "pending", succeeded: "succeeded", failed: "failed", canceled: "failed" } as const;
      const status = typeof result.status === "string" && Object.hasOwn(statuses, result.status) ? statuses[result.status as keyof typeof statuses] : undefined;
      if (expected.mode !== settings.mode || !status || result.requestedCharge !== expected.chargeId || result.requestedAmount !== expected.amount || result.requestedCurrency !== expected.currency) throw new Error("Invalid Creem refund response");
      return { id: null, status };
    },
    getCheckout: client.getCheckout, getProduct: client.getProduct, getTransaction: client.getTransaction, listProductTransactions: client.listProductTransactions,
    getSubscription: client.getSubscription,
    cancelSubscription(input: Readonly<{ id: string; when: "now" | "period_end" }>) { return client.cancelSubscription(input.id, input.when); },
  });
}
