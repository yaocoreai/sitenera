import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import type { SubscriptionStatus } from "../contracts.ts";
import { recordSubscriptionObservation, type SubscriptionReader } from "../subscription.ts";
import { matchesWaffoMoney } from "./waffo-money.ts";

const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
function timestamp(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid Waffo subscription timestamp");
  return new Date(value).toISOString();
}
const zero = (value: unknown) => typeof value === "string" && /^0+(?:\.0+)?$/.test(value);

export async function reconcileWaffoSubscription(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ account: string; mode: "test" | "live"; providerSubscriptionId: string; expectedCheckoutId?: string; reader: SubscriptionReader }>) {
  const db = orm(deps.database);
  const existing = await db
    .table("payment_subscription")
    .select("checkout_id", "version", "status", "current_period_end")
    .where("driver", "waffo")
    .where("account", input.account)
    .where("mode", input.mode)
    .where("provider_subscription_id", input.providerSubscriptionId)
    .first<{
      checkout_id: string;
      version: number;
      status: string;
      current_period_end: string | null;
    }>();
  const order = await input.reader.getSubscription(input.providerSubscriptionId);
  const checkoutId = existing?.checkout_id ?? order.orderMerchantExternalId;
  if (order.id !== input.providerSubscriptionId || typeof checkoutId !== "string" || (input.expectedCheckoutId !== undefined && checkoutId !== input.expectedCheckoutId) || order.orderMerchantExternalId !== checkoutId || obj(obj(order.productVersion).metadata).checkoutId !== checkoutId) throw new Error("Waffo subscription association mismatch");
  const checkout = await db
    .table("payment_checkout")
    .select("id", "purchase_snapshot", "amount", "currency")
    .where("id", checkoutId)
    .where("driver", "waffo")
    .where("account", input.account)
    .where("mode", input.mode)
    .first<{ id: string; purchase_snapshot: string; amount: number; currency: string }>();
  if (!checkout) throw new Error("Waffo checkout is unavailable");
  const purchase = obj(JSON.parse(checkout.purchase_snapshot)), snapshot = obj(order.priceSnapshot), regular = obj(snapshot.regularPhase), special = obj(snapshot.specialPhase);
  const product = obj(order.subscriptionProduct);
  if (purchase.kind !== "recurring" || (purchase.interval !== "month" && purchase.interval !== "year") || order.billingPeriod !== (purchase.interval === "month" ? "monthly" : "yearly") ||
    typeof product.id !== "string" || !/^PROD_[A-Za-z0-9]{22}$/.test(product.id) || snapshot.currency !== checkout.currency ||
    !matchesWaffoMoney(regular.total, { amount: Number(checkout.amount), currency: checkout.currency }) ||
    (purchase.trialDays ? snapshot.specialPhaseDays !== purchase.trialDays || !zero(special.total) : snapshot.specialPhaseDays != null)) throw new Error("Waffo subscription price mismatch");
  const statuses: Readonly<Record<string, SubscriptionStatus>> = { pending: "pending", active: "active", trialing: "trialing", canceling: "active", past_due: "past_due", canceled: "canceled", closed: "ended", expired: "ended" };
  let status = typeof order.status === "string" ? statuses[order.status] : undefined;
  if (!status) throw new Error("Invalid Waffo subscription status");
  const start = timestamp(order.currentPeriodStart), end = timestamp(order.currentPeriodEnd);
  if ((status === "active" || status === "trialing") && (!start || !end)) throw new Error("Waffo subscription period is missing");
  if (purchase.trialDays && (status === "active" || status === "trialing")) {
    if (!Array.isArray(order.payments)) throw new Error("Waffo subscription payments are unavailable");
    const paid = order.payments.some((payment) => {
      const row = obj(payment), details = obj(row.amountDetails);
      if (row.status !== "succeeded") return false;
      if (details.currency !== checkout.currency || typeof details.amount !== "string" || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(details.amount)) throw new Error("Waffo subscription payment amount is unavailable");
      return !zero(details.amount);
    });
    if (!paid && order.status === "canceling" && end && ((existing?.status === "trialing" && existing.current_period_end === end) ||
      (start && Date.parse(end) - Date.parse(start) === Number(purchase.trialDays) * 24 * 60 * 60 * 1000))) status = "trialing";
    if (!paid && status !== "trialing") throw new Error("Waffo subscription payment state is incomplete");
  }
  return recordSubscriptionObservation(deps, { driver: "waffo", account: input.account, mode: input.mode, providerSubscriptionId: input.providerSubscriptionId,
    checkoutId, expectedVersion: existing ? Number(existing.version) : 0, status, cancelAtPeriodEnd: order.status === "canceling",
    trialEnd: status === "trialing" ? end : null, currentPeriodEnd: end, ...(status === "pending" ? {} : { completeCheckout: true }) });
}
