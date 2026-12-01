import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import type { SubscriptionStatus } from "../contracts.ts";
import { recordSubscriptionObservation, type SubscriptionReader } from "../subscription.ts";

const object = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const entityId = (value: unknown) => typeof value === "string" ? value : object(value).id;
function timestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid Creem subscription timestamp");
  return new Date(value).toISOString();
}

export async function reconcileCreemSubscription(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ account: string; mode: "test" | "live"; providerSubscriptionId: string; reader: SubscriptionReader; localCheckoutId?: string }>) {
  const db = deps.database;
  const queries = orm(db);
  const existing = await queries
    .table("payment_subscription")
    .select("checkout_id", "version", "status", "current_period_end")
    .where("driver", "creem")
    .where("account", input.account)
    .where("mode", input.mode)
    .where("provider_subscription_id", input.providerSubscriptionId)
    .first<{
      checkout_id: string;
      version: number;
      status: string;
      current_period_end: string | null;
    }>();
  const remote = await input.reader.getSubscription(input.providerSubscriptionId);
  const mode = input.mode === "live" ? "prod" : "test";
  const metadata = object(remote.metadata);
  const localId = existing?.checkout_id ?? input.localCheckoutId ?? metadata.checkout_id;
  if (remote.id !== input.providerSubscriptionId || remote.mode !== mode || typeof localId !== "string" || !input.reader.getCheckout || !input.reader.getProduct ||
    (input.localCheckoutId !== undefined && input.localCheckoutId !== localId) || (metadata.checkout_id !== undefined && metadata.checkout_id !== localId)) throw new Error("Creem subscription is not linked to checkout");
  const row = await queries
    .table("payment_checkout")
    .select("id", "purchase_snapshot", "provider_checkout_id", "amount", "currency")
    .where("id", localId)
    .where("driver", "creem")
    .where("account", input.account)
    .where("mode", input.mode)
    .first<{
      id: string;
      purchase_snapshot: string;
      provider_checkout_id: string | null;
      amount: number;
      currency: string;
    }>();
  if (!row?.provider_checkout_id) throw new Error("Creem subscription checkout is unavailable");
  const purchase = object(JSON.parse(row.purchase_snapshot));
  const checkout = await input.reader.getCheckout(row.provider_checkout_id);
  const productId = entityId(checkout.product);
  if (purchase.kind !== "recurring" || (purchase.interval !== "month" && purchase.interval !== "year") || checkout.id !== row.provider_checkout_id || checkout.mode !== mode || checkout.status !== "completed" || checkout.request_id !== row.id ||
    entityId(checkout.subscription) !== input.providerSubscriptionId || typeof productId !== "string" || entityId(remote.product) !== productId) throw new Error("Creem subscription checkout mismatch");
  const product = await input.reader.getProduct(productId);
  if (product.id !== productId || product.mode !== mode || product.price !== Number(row.amount) || product.currency !== row.currency || product.billing_type !== "recurring" ||
    product.tax_mode !== "inclusive" || product.billing_period !== (purchase.interval === "month" ? "every-month" : "every-year") ||
    (product.trial_period_days ?? null) !== (purchase.trialDays ?? null) || (product.trial_price ?? 0) !== 0) throw new Error("Creem subscription price mismatch");
  const statuses: Readonly<Record<string, SubscriptionStatus>> = { active: "active", trialing: "trialing", scheduled_cancel: "active", past_due: "past_due", unpaid: "past_due", paused: "paused", canceled: "canceled" };
  let status = typeof remote.status === "string" ? statuses[remote.status] : undefined;
  if (!status) throw new Error("Invalid Creem subscription status");
  const end = timestamp(remote.current_period_end_date);
  const start = timestamp(remote.current_period_start_date);
  if (remote.status === "scheduled_cancel" && end && purchase.trialDays && !remote.last_transaction_id &&
    ((existing?.status === "trialing" && existing.current_period_end === end) ||
      (start && Date.parse(end) - Date.parse(start) === Number(purchase.trialDays) * 24 * 60 * 60 * 1000))) status = "trialing";
  if ((status === "active" || status === "trialing") && !end) throw new Error("Creem subscription period is missing");
  return recordSubscriptionObservation(deps, { driver: "creem", account: input.account, mode: input.mode, providerSubscriptionId: input.providerSubscriptionId,
    checkoutId: row.id, expectedVersion: existing ? Number(existing.version) : 0, status, cancelAtPeriodEnd: remote.status === "scheduled_cancel",
    trialEnd: status === "trialing" ? end : null, currentPeriodEnd: end, completeCheckout: true });
}
