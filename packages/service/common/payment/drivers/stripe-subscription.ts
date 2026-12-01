import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import type { Subscription, SubscriptionStatus } from "../contracts.ts";
import { recordSubscriptionObservation, type SubscriptionReader } from "../subscription.ts";
import { assertStripeCheckoutReturnUrls } from "../return-url.ts";

type Dependencies = Readonly<{ database: Database; queue: Queue }>;
type CheckoutRow = Readonly<{
  id: string; purchase_snapshot: string; provider_checkout_id: string | null; return_url: string | null; cancel_url: string | null;
}>;

export async function reconcileStripeSubscription(deps: Dependencies, input: Readonly<{
  account: string; mode: "test" | "live"; providerSubscriptionId: string; reader: SubscriptionReader;
}>): Promise<Subscription> {
  const db = orm(deps.database);
  const existing = await db
    .table("payment_subscription")
    .select("checkout_id", "version")
    .where("driver", "stripe")
    .where("account", input.account)
    .where("mode", input.mode)
    .where("provider_subscription_id", input.providerSubscriptionId)
    .first<{ checkout_id: string; version: number }>();
  const remote = await input.reader.getSubscription(input.providerSubscriptionId);
  if (remote.id !== input.providerSubscriptionId || remote.livemode !== (input.mode === "live") ||
    !remote.metadata || typeof remote.metadata !== "object" || !("checkout_id" in remote.metadata) ||
    typeof remote.metadata.checkout_id !== "string" || typeof remote.cancel_at_period_end !== "boolean") {
    throw new Error("Stripe subscription is not linked to a checkout");
  }
  const status = stripeSubscriptionStatus(remote.status);
  const checkout = await db
    .table("payment_checkout")
    .select(
      "id",
      "purchase_snapshot",
      "provider_checkout_id",
      "return_url",
      "cancel_url",
      "subject_kind",
      "subject_id",
      "reference_kind",
      "reference_id",
    )
    .where("id", remote.metadata.checkout_id)
    .where("driver", "stripe")
    .where("account", input.account)
    .where("mode", input.mode)
    .first<CheckoutRow>();
  if (!checkout || (existing && existing.checkout_id !== checkout.id)) throw new Error("Stripe subscription checkout mismatch");
  const snapshot: unknown = JSON.parse(checkout.purchase_snapshot);
  if (!snapshot || typeof snapshot !== "object" || !("kind" in snapshot) || snapshot.kind !== "recurring" ||
    !("amount" in snapshot) || !snapshot.amount || typeof snapshot.amount !== "object" ||
    !("amount" in snapshot.amount) || !("currency" in snapshot.amount) || !("interval" in snapshot)) {
    throw new Error("Payment subscription purchase is invalid");
  }
  const items = remote.items;
  if (!items || typeof items !== "object" || !("data" in items) || !Array.isArray(items.data) || items.data.length !== 1 ||
    ("has_more" in items && items.has_more !== false)) throw new Error("Stripe subscription items do not match purchase");
  const item = items.data[0] as Record<string, unknown>;
  const price = item.price;
  if (!price || typeof price !== "object" || !("id" in price) || !("unit_amount" in price) || !("currency" in price) ||
    !("recurring" in price) || !price.recurring || typeof price.recurring !== "object" || !("interval" in price.recurring) ||
    !("interval_count" in price.recurring) || price.recurring.interval_count !== 1 || !("usage_type" in price.recurring) || price.recurring.usage_type !== "licensed" ||
    !("billing_scheme" in price) || price.billing_scheme !== "per_unit" ||
    ("transform_quantity" in price && price.transform_quantity != null) || ("custom_unit_amount" in price && price.custom_unit_amount != null) || item.quantity !== 1 ||
    price.unit_amount !== snapshot.amount.amount || price.currency !== String(snapshot.amount.currency).toLowerCase() ||
    price.recurring.interval !== snapshot.interval) {
    throw new Error("Stripe subscription price does not match purchase");
  }
  const trialEnd = stripeTime(remote.trial_end);
  const periodEnd = stripeTime(item.current_period_end);
  if (!existing) await verifySubscriptionCheckout(deps.database, input, checkout, snapshot.amount as { amount: unknown; currency: unknown }, "trialDays" in snapshot && Boolean(snapshot.trialDays));
  return recordSubscriptionObservation(deps, {
    driver: "stripe", account: input.account, mode: input.mode, providerSubscriptionId: input.providerSubscriptionId,
    checkoutId: checkout.id, expectedVersion: existing ? Number(existing.version) : 0, status,
    cancelAtPeriodEnd: remote.cancel_at_period_end, trialEnd, currentPeriodEnd: periodEnd,
    ...(status === "pending" ? {} : { completeCheckout: true }),
  });
}

async function verifySubscriptionCheckout(database: Database, input: Readonly<{
  mode: "test" | "live"; providerSubscriptionId: string; reader: SubscriptionReader;
}>, checkout: CheckoutRow, amount: { amount: unknown; currency: unknown }, trial: boolean): Promise<void> {
  let session: Readonly<Record<string, unknown>>;
  if (checkout.provider_checkout_id) {
    if (!input.reader.getCheckout) throw new Error("Stripe subscription checkout is not available");
    session = await input.reader.getCheckout(checkout.provider_checkout_id);
  } else {
    if (!input.reader.listCheckoutSessionsForSubscription) throw new Error("Stripe subscription checkout is not available");
    const page = await input.reader.listCheckoutSessionsForSubscription(input.providerSubscriptionId);
    if (page.has_more !== false || !Array.isArray(page.data) || page.data.length !== 1 ||
      !page.data[0] || typeof page.data[0] !== "object" || Array.isArray(page.data[0])) throw new Error("Stripe subscription checkout is not available");
    session = page.data[0] as Readonly<Record<string, unknown>>;
  }
  if (typeof session.id !== "string" || !session.id || (checkout.provider_checkout_id && session.id !== checkout.provider_checkout_id) ||
    session.livemode !== (input.mode === "live") || session.mode !== "subscription" || session.subscription !== input.providerSubscriptionId ||
    session.client_reference_id !== checkout.id || !session.metadata || typeof session.metadata !== "object" ||
    !("checkout_id" in session.metadata) || session.metadata.checkout_id !== checkout.id ||
    session.currency !== String(amount.currency).toLowerCase() || (session.amount_total !== amount.amount && !(trial && session.amount_total === 0))) {
    throw new Error("Stripe subscription checkout association mismatch");
  }
  assertStripeCheckoutReturnUrls(session, checkout);
  const db = orm(database);
  await db
    .table("payment_checkout")
    .where("id", checkout.id)
    .whereNull("provider_checkout_id")
    .update({
      provider_checkout_id: session.id,
      version: increment("version", 1),
      updated_at: new Date().toISOString(),
    })
    .run();
  const linked = await db
    .table("payment_checkout")
    .select("provider_checkout_id")
    .where("id", checkout.id)
    .first<{ provider_checkout_id: string | null }>();
  if (linked?.provider_checkout_id !== session.id) throw new Error("Stripe subscription checkout association mismatch");
}

function stripeSubscriptionStatus(status: unknown): SubscriptionStatus {
  switch (status) {
    case "incomplete": return "pending";
    case "incomplete_expired": return "ended";
    case "trialing": return "trialing";
    case "active": return "active";
    case "past_due": case "unpaid": return "past_due";
    case "paused": return "paused";
    case "canceled": return "canceled";
    default: throw new Error("Unsupported Stripe subscription status");
  }
}

function stripeTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error("Invalid Stripe subscription timestamp");
  const date = new Date(Number(value) * 1000);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid Stripe subscription timestamp");
  return date.toISOString();
}
