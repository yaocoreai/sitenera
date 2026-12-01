import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import type { SubscriptionStatus } from "../contracts.ts";
import { recordSubscriptionObservation, type SubscriptionReader } from "../subscription.ts";
import { recordChargeObservation } from "../charge.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createPaddleDriver } from "./paddle.ts";
import { reconcilePaddleTransaction } from "./paddle-reconcile.ts";

const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const timestamp = (value: unknown): string | null => {
  if (value == null) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid Paddle subscription timestamp");
  return new Date(value).toISOString();
};

export async function reconcilePaddleSubscription(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ settings: PaymentSourceSettings; subscriptionId: string; expectedCheckoutId?: string; fetch?: typeof fetch }>) {
  const driver = createPaddleDriver(input.settings, input.fetch ? { fetch: input.fetch } : {});
  return reconcilePaddleSubscriptionWithReader(deps, { account: input.settings.accountId, mode: input.settings.mode, providerSubscriptionId: input.subscriptionId, expectedCheckoutId: input.expectedCheckoutId, reader: driver });
}

export async function reconcilePaddleSubscriptionWithReader(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ account: string; mode: "test" | "live"; providerSubscriptionId: string; expectedCheckoutId?: string; reader: SubscriptionReader }>) {
  const { database } = deps;
  const settings = { accountId: input.account, mode: input.mode };
  const subscriptionId = input.providerSubscriptionId;
  if (!input.reader.getTransaction) throw new Error("Paddle transaction reader is unavailable");
  const db = orm(database);
  const existing = await db
    .table("payment_subscription")
    .select("checkout_id", "version")
    .where("driver", "paddle")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_subscription_id", subscriptionId)
    .first<{ checkout_id: string; version: number }>();
  const remote = await input.reader.getSubscription(subscriptionId);
  const metadata = obj(remote.custom_data);
  const checkoutId = existing?.checkout_id ?? metadata.checkout_id;
  if (remote.id !== subscriptionId || typeof checkoutId !== "string" || (input.expectedCheckoutId !== undefined && input.expectedCheckoutId !== checkoutId) || (metadata.checkout_id != null && metadata.checkout_id !== checkoutId)) throw new Error("Paddle subscription association mismatch");
  const checkout = await db
    .table("payment_checkout")
    .select("provider_checkout_id", "purchase_snapshot", "amount", "currency")
    .where("id", checkoutId)
    .where("driver", "paddle")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .first<{
      provider_checkout_id: string | null;
      purchase_snapshot: string;
      amount: number;
      currency: string;
    }>();
  if (!checkout?.provider_checkout_id) throw new Error("Paddle subscription checkout is unavailable");
  const initial = await reconcilePaddleTransaction(deps, { settings, transactionId: checkout.provider_checkout_id, expectedCheckoutId: checkoutId, expectedSubscriptionId: subscriptionId, expectedKind: "recurring", getTransaction: input.reader.getTransaction });
  if (initial.kind !== "recurring" || initial.checkoutId !== checkoutId || initial.transaction.subscription_id !== subscriptionId) throw new Error("Paddle subscription transaction mismatch");
  const purchase = obj(JSON.parse(checkout.purchase_snapshot));
  const items = Array.isArray(remote.items) ? remote.items : [];
  const item = obj(items[0]), price = obj(item.price), unit = obj(price.unit_price), cycle = obj(remote.billing_cycle);
  if (remote.currency_code !== checkout.currency || items.length !== 1 || item.quantity !== 1 || item.recurring !== true || unit.amount !== String(checkout.amount) || unit.currency_code !== checkout.currency ||
    price.tax_mode !== "internal" || cycle.interval !== purchase.interval || cycle.frequency !== 1) throw new Error("Paddle subscription price mismatch");
  const statuses: Readonly<Record<string, SubscriptionStatus>> = { active: "active", trialing: "trialing", past_due: "past_due", paused: "paused", canceled: "canceled" };
  const status = typeof remote.status === "string" ? statuses[remote.status] : undefined;
  if (!status) throw new Error("Invalid Paddle subscription status");
  const end = timestamp(obj(remote.current_billing_period).ends_at);
  if ((status === "active" || status === "trialing") && !end) throw new Error("Paddle subscription period is missing");
  const change = obj(remote.scheduled_change);
  const subscription = await recordSubscriptionObservation(deps, { driver: "paddle", account: settings.accountId, mode: settings.mode, providerSubscriptionId: subscriptionId,
    checkoutId, expectedVersion: existing ? Number(existing.version) : 0, status, cancelAtPeriodEnd: change.action === "cancel", trialEnd: status === "trialing" ? end : null, currentPeriodEnd: end, completeCheckout: true });
  if (!initial.freeTrial) await recordChargeObservation(deps, { driver: "paddle", account: settings.accountId, mode: settings.mode, checkoutId,
    verifiedSubscriptionId: subscriptionId, providerChargeId: checkout.provider_checkout_id, amount: { amount: Number(checkout.amount), currency: checkout.currency }, status: "succeeded", completeCheckout: true });
  return subscription;
}
