import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { recordChargeObservation } from "../charge.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { checkoutReturnUrl } from "../return-url.ts";

const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};

export async function reconcilePaddleTransaction(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ settings: Pick<PaymentSourceSettings, "accountId" | "mode">; transactionId: string; expectedCheckoutId?: string; expectedSubscriptionId?: string; expectedKind?: "one_time" | "recurring"; getTransaction(id: string): Promise<Readonly<Record<string, unknown>>> }>) {
  const transaction = await input.getTransaction(input.transactionId);
  const metadata = obj(transaction.custom_data);
  if (transaction.id !== input.transactionId || typeof metadata.checkout_id !== "string" || (input.expectedCheckoutId !== undefined && metadata.checkout_id !== input.expectedCheckoutId) ||
    (input.expectedSubscriptionId !== undefined && transaction.subscription_id !== input.expectedSubscriptionId)) throw new Error("Paddle transaction is not linked to checkout");
  const db = orm(deps.database);
  const row = await db
    .table("payment_checkout")
    .select("id", "provider_checkout_id", "purchase_snapshot", "amount", "currency", "return_url")
    .where("id", metadata.checkout_id)
    .where("driver", "paddle")
    .where("account", input.settings.accountId)
    .where("mode", input.settings.mode)
    .first<{
      id: string;
      provider_checkout_id: string | null;
      purchase_snapshot: string;
      amount: number;
      currency: string;
      return_url: string | null;
    }>();
  if (!row || (row.provider_checkout_id && row.provider_checkout_id !== input.transactionId) || !row.return_url || metadata.success_url !== checkoutReturnUrl(row.return_url, row.id)) throw new Error("Paddle checkout association mismatch");
  const purchase = obj(JSON.parse(row.purchase_snapshot));
  if ((purchase.kind !== "one_time" && purchase.kind !== "recurring") || (purchase.kind === "recurring" && purchase.interval !== "month" && purchase.interval !== "year")) throw new Error("Invalid Paddle purchase");
  if (input.expectedKind !== undefined && purchase.kind !== input.expectedKind) throw new Error("Paddle transaction purchase mismatch");
  if (transaction.status !== "completed" || transaction.currency_code !== row.currency) throw new Error("Paddle transaction is not ready");
  const items = Array.isArray(transaction.items) ? transaction.items : [];
  const item = obj(items[0]), price = obj(item.price), unit = obj(price.unit_price), cycle = obj(price.billing_cycle), trial = obj(price.trial_period);
  if (items.length !== 1 || item.quantity !== 1 || unit.amount !== String(row.amount) || unit.currency_code !== row.currency || price.tax_mode !== "internal" ||
    (purchase.kind === "one_time" ? price.billing_cycle != null || price.trial_period != null : cycle.interval !== purchase.interval || cycle.frequency !== 1 ||
      (purchase.trialDays ? trial.interval !== "day" || trial.frequency !== purchase.trialDays || trial.unit_price != null || (Array.isArray(trial.unit_price_overrides) && trial.unit_price_overrides.length !== 0) : price.trial_period != null))) throw new Error("Paddle transaction price mismatch");
  const details = obj(transaction.details), totals = obj(details.totals);
  const freeTrial = purchase.kind === "recurring" && Boolean(purchase.trialDays);
  if (totals.grand_total !== (freeTrial ? "0" : String(row.amount))) throw new Error("Paddle transaction amount mismatch");
  await db
    .table("payment_checkout")
    .where(
      expr.all(
        expr.eq(expr.col("id"), row.id),
        expr.any(
          expr.isNull(expr.col("provider_checkout_id")),
          expr.eq(expr.col("provider_checkout_id"), input.transactionId),
        ),
      ),
    )
    .update({ provider_checkout_id: input.transactionId, updated_at: new Date().toISOString() })
    .run();
  const linked = await db
    .table("payment_checkout")
    .select("provider_checkout_id")
    .where("id", row.id)
    .first<{ provider_checkout_id: string | null }>();
  if (linked?.provider_checkout_id !== input.transactionId) throw new Error("Paddle checkout association mismatch");
  if (purchase.kind === "one_time") await recordChargeObservation(deps, { driver: "paddle", account: input.settings.accountId, mode: input.settings.mode, checkoutId: row.id,
    providerChargeId: input.transactionId, amount: { amount: Number(row.amount), currency: row.currency }, status: "succeeded", completeCheckout: true });
  return { transaction, checkoutId: row.id, kind: purchase.kind, freeTrial };
}
