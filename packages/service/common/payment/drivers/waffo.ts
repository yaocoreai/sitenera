import { BillingPeriod, TaxCategory } from "@waffo/pancake-ts";
import type { CheckoutExpectation } from "../checkout.ts";
import type { RefundExpectation } from "../refund.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createWaffoClient } from "./waffo-client.ts";
import { matchesWaffoMoney, waffoMoney } from "./waffo-money.ts";

type Input = Readonly<{ checkoutId: string; idempotencyKey: string; successUrl: string; kind: "one_time" | "recurring"; price: Readonly<{ amount: { amount: number; currency: string }; description: string; interval?: "month" | "year" }>; trialDays?: number }>;
const object = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const validId = (value: unknown, prefix: string): value is string => typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9]{22}$`).test(value);
function checkoutUrl(value: unknown, sessionId?: string): URL {
  let url: URL;
  try { url = new URL(String(value)); } catch { throw new Error("Invalid Waffo checkout response"); }
  if (url.protocol !== "https:" || url.hostname !== "pancake.waffo.ai" || url.port || url.username || url.password || url.hash || url.search ||
    !/^\/store\/[A-Za-z0-9_-]+\/checkout\/CHK_[A-Za-z0-9]{22}$/.test(url.pathname) || (sessionId && !url.pathname.endsWith(`/${sessionId}`))) throw new Error("Invalid Waffo checkout response");
  return url;
}

export function createWaffoDriver(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  const storeId = settings.options?.storeId, taxCategory = settings.options?.taxCategory;
  if (typeof storeId !== "string" || typeof taxCategory !== "string" || !Object.values(TaxCategory).includes(taxCategory as TaxCategory)) throw new TypeError("Invalid Waffo configuration");
  const client = createWaffoClient(settings, options);
  return Object.freeze({
    getAccount: client.getAccount,
    async createCheckout(input: Input) {
      if (!input.price.description.trim() || input.price.description.length > 64 || (input.kind === "recurring" && input.price.interval !== "month" && input.price.interval !== "year") ||
        (input.trialDays !== undefined && (!Number.isSafeInteger(input.trialDays) || input.trialDays < 1 || input.trialDays > 365))) throw new TypeError("Invalid Waffo checkout");
      const amount = waffoMoney(input.price.amount);
      const productInput = { storeId, name: input.price.description, prices: { [input.price.amount.currency]: { amount, taxCategory: taxCategory as TaxCategory } },
        metadata: { checkoutId: input.checkoutId, ...(input.trialDays ? { trialDays: input.trialDays } : {}) } };
      const created = input.kind === "one_time" ? await client.createOneTimeProduct(productInput, `${input.idempotencyKey}-product`) :
        await client.createSubscriptionProduct({ ...productInput, billingPeriod: input.price.interval === "month" ? BillingPeriod.Monthly : BillingPeriod.Yearly }, `${input.idempotencyKey}-product`);
      let product = created.product;
      if (!validId(product.id, "PROD")) throw new Error("Invalid Waffo product response");
      if (settings.mode === "live") product = (input.kind === "one_time" ? await client.publishOneTimeProduct(product.id, `${input.idempotencyKey}-publish`) : await client.publishSubscriptionProduct(product.id, `${input.idempotencyKey}-publish`)).product;
      const price = object(object(product.prices)[input.price.amount.currency]), metadata = object(product.metadata);
      if (product.storeId !== storeId || product.name !== input.price.description || !validId(product.id, "PROD") || !matchesWaffoMoney(price.amount, input.price.amount) || price.taxCategory !== taxCategory ||
        price.trialAmount != null || metadata.checkoutId !== input.checkoutId || (metadata.trialDays ?? null) !== (input.trialDays ?? null) ||
        (input.kind === "recurring" && object(product).billingPeriod !== (input.price.interval === "month" ? "monthly" : "yearly"))) throw new Error("Invalid Waffo product response");
      const session = await client.createCheckout({ productId: product.id, currency: input.price.amount.currency, successUrl: input.successUrl,
        orderMerchantExternalId: input.checkoutId, ...(input.kind === "recurring" ? { withTrial: Boolean(input.trialDays) } : {}) }, `${input.idempotencyKey}-session`);
      return { sessionId: session.sessionId, checkoutUrl: session.checkoutUrl, expiresAt: session.expiresAt, productId: product.id, checkoutId: input.checkoutId,
        mode: settings.mode, kind: input.kind, amount: input.price.amount, trial: Boolean(input.trialDays), successUrl: input.successUrl };
    },
    normalizeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation) {
      const amount = object(result.amount);
      const url = checkoutUrl(result.checkoutUrl, typeof result.sessionId === "string" ? result.sessionId : undefined);
      if (!validId(result.sessionId, "CHK") || !validId(result.productId, "PROD") || result.checkoutId !== expected.checkoutId || result.mode !== expected.mode || result.kind !== expected.kind ||
        amount.amount !== expected.amount.amount || amount.currency !== expected.amount.currency || result.trial !== expected.trial || result.successUrl !== expected.successUrl ||
        typeof result.expiresAt !== "string" || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error("Invalid Waffo checkout response");
      return { id: result.sessionId, clientAction: { sdk: "waffo", data: { productId: result.productId, checkoutUrl: url.toString(), expiresAt: result.expiresAt } } };
    },
    async openCheckout(input: Readonly<{ action: import("../contracts.ts").CheckoutClientAction; subjectIdentity: string }>) {
      const data = input.action.data;
      if (input.action.sdk !== "waffo" || !validId(data.productId, "PROD") || typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt)) || Date.parse(data.expiresAt) <= Date.now() ||
        !/^sitenera_[a-f0-9]{64}$/.test(input.subjectIdentity)) throw new Error("Invalid Waffo checkout action");
      const url = checkoutUrl(data.checkoutUrl);
      const session = await client.issueToken(data.productId, input.subjectIdentity);
      if (typeof session.token !== "string" || !/^[A-Za-z0-9_.-]{1,8192}$/.test(session.token) || typeof session.expiresAt !== "string" || !Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= Date.now()) throw new Error("Invalid Waffo customer session");
      url.hash = `token=${session.token}`;
      return { url: url.toString() };
    },
    async createRefund(input: Readonly<{ chargeId: string; amount: number; currency: string; idempotencyKey: string; refundId: string; subjectIdentity: string }>) {
      if (!validId(input.chargeId, "PAY")) throw new TypeError("Invalid Waffo payment");
      return client.createRefundTicket({ paymentId: input.chargeId, reason: "Refund requested", requestedAmount: { amount: waffoMoney({ amount: input.amount, currency: input.currency }), currency: input.currency }, refundTicketMerchantExternalId: input.refundId }, input.idempotencyKey);
    },
    normalizeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation) {
      const ticket = object(result.ticket), version = object(ticket.versionData), requested = object(version.requestedAmount);
      const status = ["pending", "under_review", "approved", "processing", "rejected", "returned", "failed", "cancelled", "succeeded"].includes(String(ticket.status)) ? "pending" as const : undefined;
      if (expected.mode !== settings.mode || !expected.refundId || ticket.refundTicketMerchantExternalId !== expected.refundId || !validId(ticket.id, "TKT") || ticket.subjectId !== expected.chargeId ||
        (version.requestedAmount != null && (requested.currency !== expected.currency || !matchesWaffoMoney(requested.amount, { amount: expected.amount, currency: expected.currency }))) || !status) throw new Error("Invalid Waffo refund ticket");
      return { id: ticket.id, status };
    },
    issueToken: client.issueToken,
    async getSubscription(id: string) {
      if (!validId(id, "ORD")) throw new TypeError("Invalid Waffo subscription");
      const data = await client.query<{ subscriptionOrder: unknown }>(`query ($id: String!) { subscriptionOrder(id: $id) {
        id status testMode orderMerchantExternalId store { id } billingPeriod createdAt currentPeriodStart currentPeriodEnd canceledAt
        priceSnapshot { currency specialPhaseDays regularPhase { total } specialPhase { total } }
        subscriptionProduct { id } productVersion { metadata } payments { id status amountDetails { amount currency } snapshotAmountDetails { currency total } }
      } }`, { id });
      const order = object(data.subscriptionOrder);
      if (order.id !== id || order.testMode !== (settings.mode === "test") || object(order.store).id !== storeId) throw new Error("Waffo subscription source mismatch");
      return order;
    },
    async cancelSubscription(input: Readonly<{ id: string; idempotencyKey: string }>) { return { ...await client.cancelSubscription(input.id, input.idempotencyKey) }; },
    query: client.query,
  });
}
