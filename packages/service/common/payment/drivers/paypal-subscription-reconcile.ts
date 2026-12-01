import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import type { SubscriptionStatus } from "../contracts.ts";
import { recordSubscriptionObservation, type SubscriptionReader } from "../subscription.ts";
import { paypalSubscriptionProductId, validatePayPalPlan } from "./paypal-subscriptions.ts";

const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
function timestamp(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid PayPal billing timestamp");
  return new Date(value).toISOString();
}

export async function reconcilePayPalSubscription(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ account: string; mode: "test" | "live"; providerSubscriptionId: string; expectedCheckoutId?: string; reader: SubscriptionReader }>) {
  if (!input.reader.getPlan) throw new Error("PayPal plan reader is unavailable");
  const db = orm(deps.database);
  const existing = await db
    .table("payment_subscription")
    .select("checkout_id", "version")
    .where("driver", "paypal")
    .where("account", input.account)
    .where("mode", input.mode)
    .where("provider_subscription_id", input.providerSubscriptionId)
    .first<{ checkout_id: string; version: number }>();
  const remote = await input.reader.getSubscription(input.providerSubscriptionId);
  const checkoutId = existing?.checkout_id ?? remote.custom_id;
  if (remote.id !== input.providerSubscriptionId || typeof checkoutId !== "string" || (input.expectedCheckoutId !== undefined && checkoutId !== input.expectedCheckoutId) || remote.custom_id !== checkoutId || typeof remote.plan_id !== "string" || remote.plan_overridden === true ||
    (remote.quantity != null && !/^1(?:\.0+)?$/.test(String(remote.quantity)))) throw new Error("PayPal subscription association mismatch");
  const checkout = await db
    .table("payment_checkout")
    .select("id", "provider_checkout_id", "purchase_snapshot", "amount", "currency")
    .where("id", checkoutId)
    .where("driver", "paypal")
    .where("account", input.account)
    .where("mode", input.mode)
    .first<{
      id: string;
      provider_checkout_id: string | null;
      purchase_snapshot: string;
      amount: number;
      currency: string;
    }>();
  if (!checkout || (checkout.provider_checkout_id && checkout.provider_checkout_id !== input.providerSubscriptionId)) throw new Error("PayPal checkout association mismatch");
  const purchase = obj(JSON.parse(checkout.purchase_snapshot));
  if (purchase.kind !== "recurring" || (purchase.interval !== "month" && purchase.interval !== "year") || (purchase.trialDays !== undefined && (!Number.isSafeInteger(purchase.trialDays) || Number(purchase.trialDays) < 1 || Number(purchase.trialDays) > 365))) throw new Error("Invalid PayPal purchase");
  const plan = await input.reader.getPlan(remote.plan_id);
  if (plan.id !== remote.plan_id) throw new Error("PayPal plan identity mismatch");
  validatePayPalPlan(plan, { productId: await paypalSubscriptionProductId(checkoutId), amount: { amount: Number(checkout.amount), currency: checkout.currency }, interval: purchase.interval,
    ...(typeof purchase.trialDays === "number" ? { trialDays: purchase.trialDays } : {}) });
  const statuses: Readonly<Record<string, SubscriptionStatus>> = { APPROVAL_PENDING: "pending", APPROVED: "pending", ACTIVE: "active", SUSPENDED: "paused", CANCELLED: "canceled", EXPIRED: "ended" };
  let status = typeof remote.status === "string" ? statuses[remote.status] : undefined;
  if (!status) throw new Error("Invalid PayPal subscription status");
  const billing = obj(remote.billing_info), end = timestamp(billing.next_billing_time);
  if (status === "active" && purchase.trialDays) {
    const cycles = Array.isArray(billing.cycle_executions) ? billing.cycle_executions.map(obj) : [];
    const trial = cycles.find((cycle) => cycle.tenure_type === "TRIAL" && cycle.sequence === 1);
    if (!trial || !Number.isSafeInteger(trial.cycles_completed)) throw new Error("PayPal trial state is unavailable");
    if ((trial.cycles_completed !== 0 && trial.cycles_completed !== 1) ||
      (trial.cycles_remaining !== undefined && trial.cycles_remaining !== 1 - Number(trial.cycles_completed))) throw new Error("Invalid PayPal trial state");
    if (trial.cycles_completed === 0) status = "trialing";
  }
  if ((status === "active" || status === "trialing") && !end) throw new Error("PayPal subscription period is missing");
  await db
    .table("payment_checkout")
    .where(
      expr.all(
        expr.eq(expr.col("id"), checkout.id),
        expr.any(
          expr.isNull(expr.col("provider_checkout_id")),
          expr.eq(expr.col("provider_checkout_id"), input.providerSubscriptionId),
        ),
      ),
    )
    .update({
      provider_checkout_id: input.providerSubscriptionId,
      updated_at: new Date().toISOString(),
    })
    .run();
  const linked = await db
    .table("payment_checkout")
    .select("provider_checkout_id")
    .where("id", checkout.id)
    .first<{ provider_checkout_id: string | null }>();
  if (linked?.provider_checkout_id !== input.providerSubscriptionId) throw new Error("PayPal checkout association mismatch");
  return recordSubscriptionObservation(deps, { driver: "paypal", account: input.account, mode: input.mode, providerSubscriptionId: input.providerSubscriptionId,
    checkoutId: checkout.id, expectedVersion: existing ? Number(existing.version) : 0, status, cancelAtPeriodEnd: false, trialEnd: status === "trialing" ? end : null, currentPeriodEnd: end,
    completeCheckout: status === "active" || status === "trialing" });
}
