import type { CheckoutExpectation } from "../checkout.ts";
import type { RefundExpectation } from "../refund.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createPaddleClient } from "./paddle-client.ts";

type CheckoutInput = Readonly<{ checkoutId: string; successUrl: string; kind: "one_time" | "recurring"; price: Readonly<{ amount: { amount: number; currency: string }; description: string; interval?: "month" | "year" }>; trialDays?: number }>;
const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};

export function createPaddleDriver(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  const page = settings.options?.checkoutPage;
  const category = settings.options?.taxCategory;
  if (typeof page !== "string" || typeof category !== "string") throw new TypeError("Invalid Paddle settings");
  const client = createPaddleClient(settings, options);
  return Object.freeze({
    getAccount: client.getAccount,
    async createCheckout(input: CheckoutInput) {
      const { amount, description, interval } = input.price;
      if (!Number.isSafeInteger(amount.amount) || amount.amount < 1 || !/^[A-Z]{3}$/.test(amount.currency) || description.trim().length < 2 || description.length > 200 ||
        (input.kind === "recurring" && interval !== "month" && interval !== "year")) throw new TypeError("Invalid Paddle checkout");
      const transaction = await client.createTransaction({ collection_mode: "automatic", currency_code: amount.currency,
        checkout: { url: page }, custom_data: { checkout_id: input.checkoutId, success_url: input.successUrl },
        items: [{ quantity: 1, price: { description, unit_price: { amount: String(amount.amount), currency_code: amount.currency }, tax_mode: "internal",
          product: { name: description, tax_category: category },
          ...(input.kind === "recurring" ? { billing_cycle: { interval, frequency: 1 }, ...(input.trialDays ? { trial_period: { interval: "day", frequency: input.trialDays } } : {}) } : {}) } }] });
      const items = Array.isArray(transaction.items) ? transaction.items : [];
      const item = obj(items[0]), price = obj(item.price), cycle = obj(price.billing_cycle), trial = obj(price.trial_period);
      if (items.length !== 1 || item.quantity !== 1 || price.tax_mode !== "internal" || obj(price.unit_price).amount !== String(amount.amount) || obj(price.unit_price).currency_code !== amount.currency ||
        (input.kind === "recurring" ? cycle.interval !== interval || cycle.frequency !== 1 || (input.trialDays ? trial.interval !== "day" || trial.frequency !== input.trialDays || trial.unit_price != null || (Array.isArray(trial.unit_price_overrides) && trial.unit_price_overrides.length !== 0) : price.trial_period != null) : price.billing_cycle != null || price.trial_period != null)) throw new Error("Invalid Paddle transaction response");
      return transaction;
    },
    normalizeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation) {
      const checkout = obj(result.checkout), custom = obj(result.custom_data);
      const items = Array.isArray(result.items) ? result.items : [];
      const price = obj(obj(items[0]).price), unit = obj(price.unit_price);
      let url: URL, base: URL;
      try { url = new URL(String(checkout.url)); base = new URL(page); } catch { throw new Error("Invalid Paddle checkout response"); }
      if (expected.mode !== settings.mode || typeof result.id !== "string" || !/^txn_[a-z0-9]{26}$/.test(result.id) || !["draft", "ready"].includes(String(result.status)) ||
        result.currency_code !== expected.amount.currency || custom.checkout_id !== expected.checkoutId || custom.success_url !== expected.successUrl ||
        items.length !== 1 || obj(items[0]).quantity !== 1 || unit.amount !== String(expected.amount.amount) || unit.currency_code !== expected.amount.currency ||
        price.tax_mode !== "internal" || Boolean(price.trial_period) !== expected.trial || Boolean(price.billing_cycle) !== (expected.kind === "recurring") ||
        url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || url.hash || url.searchParams.getAll("_ptxn").length !== 1 || url.searchParams.get("_ptxn") !== result.id || [...url.searchParams].length !== 1) throw new Error("Invalid Paddle checkout response");
      const clientToken = settings.options?.clientToken;
      if (typeof clientToken !== "string" || !(settings.mode === "test" ? /^test_[A-Za-z0-9]{27}$/ : /^live_[A-Za-z0-9]{27}$/).test(clientToken)) throw new Error("Invalid Paddle client token");
      return { id: result.id, clientAction: { sdk: "paddle", data: { transactionId: result.id, clientToken, mode: settings.mode, successUrl: expected.successUrl } } };
    },
    async createRefund(input: Readonly<{ chargeId: string; amount: number; currency: string }>) {
      if (!Number.isSafeInteger(input.amount) || input.amount < 1) throw new TypeError("Invalid Paddle refund amount");
      const transaction = await client.getTransaction(input.chargeId);
      const details = obj(transaction.details), lines = Array.isArray(details.line_items) ? details.line_items : [];
      const line = obj(lines[0]), total = obj(details.totals).grand_total;
      if (transaction.id !== input.chargeId || transaction.status !== "completed" || transaction.currency_code !== input.currency || lines.length !== 1 ||
        typeof line.id !== "string" || !/^txnitm_[a-z0-9]{26}$/.test(line.id) || typeof total !== "string" || !/^[0-9]+$/.test(total) || BigInt(total) < BigInt(input.amount)) throw new Error("Paddle transaction cannot be refunded");
      return client.createAdjustment({ action: "refund", type: "partial", tax_mode: "internal", transaction_id: input.chargeId, reason: "Refund requested",
        items: [{ item_id: line.id, type: "partial", amount: String(input.amount) }] });
    },
    normalizeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation) {
      const statuses = { pending_approval: "pending", approved: "succeeded", rejected: "failed" } as const;
      const status = typeof result.status === "string" && Object.hasOwn(statuses, result.status) ? statuses[result.status as keyof typeof statuses] : undefined;
      if (expected.mode !== settings.mode || typeof result.id !== "string" || !/^adj_[a-z0-9]{26}$/.test(result.id) || result.action !== "refund" || result.transaction_id !== expected.chargeId ||
        result.currency_code !== expected.currency || obj(result.totals).total !== String(expected.amount) || !status) throw new Error("Invalid Paddle refund response");
      return { id: result.id, status };
    },
    getTransaction: client.getTransaction, listSubscriptionTransactions: client.listSubscriptionTransactions, getSubscription: client.getSubscription, getAdjustment: client.getAdjustment,
    cancelSubscription(input: Readonly<{ id: string; when: "now" | "period_end" }>) { return client.cancelSubscription(input.id, input.when); },
  });
}
