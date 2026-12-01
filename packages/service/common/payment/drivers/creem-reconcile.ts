import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { recordChargeObservation } from "../charge.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createCreemDriver } from "./creem.ts";

const object = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const entityId = (value: unknown) => typeof value === "string" ? value : object(value).id;

export async function reconcileCreemCheckout(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ settings: PaymentSourceSettings; checkoutId: string; localId: string; fetch?: typeof fetch }>) {
  const { settings } = input;
  const db = orm(deps.database);
  const row = await db
    .table("payment_checkout")
    .select("id", "provider_checkout_id", "purchase_snapshot", "amount", "currency")
    .where("id", input.localId)
    .where("driver", "creem")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .first<{
      id: string;
      provider_checkout_id: string | null;
      purchase_snapshot: string;
      amount: number;
      currency: string;
    }>();
  if (!row || (row.provider_checkout_id && row.provider_checkout_id !== input.checkoutId)) throw new Error("Creem checkout association mismatch");
  const purchase = object(JSON.parse(row.purchase_snapshot));
  if ((purchase.kind !== "one_time" && purchase.kind !== "recurring") || (purchase.kind === "recurring" && purchase.interval !== "month" && purchase.interval !== "year")) throw new Error("Invalid Creem purchase");
  const driver = createCreemDriver(settings, input.fetch ? { fetch: input.fetch } : {});
  const checkout = await driver.getCheckout(input.checkoutId);
  const mode = settings.mode === "live" ? "prod" : "test";
  if (checkout.id !== input.checkoutId || checkout.mode !== mode || checkout.request_id !== row.id || checkout.status !== "completed") throw new Error("Creem checkout is not ready");
  const productId = entityId(checkout.product);
  if (typeof productId !== "string") throw new Error("Creem product is missing");
  const product = await driver.getProduct(productId);
  if (product.id !== productId || product.mode !== mode || product.price !== Number(row.amount) || product.currency !== row.currency || product.tax_mode !== "inclusive" ||
    product.billing_type !== (purchase.kind === "one_time" ? "onetime" : "recurring") ||
    (purchase.kind === "recurring" && (product.billing_period !== (purchase.interval === "month" ? "every-month" : "every-year") || (product.trial_period_days ?? null) !== (purchase.trialDays ?? null) || (product.trial_price ?? 0) !== 0))) {
    throw new Error("Creem product does not match purchase");
  }
  await db
    .table("payment_checkout")
    .where(
      expr.all(
        expr.eq(expr.col("id"), row.id),
        expr.any(
          expr.isNull(expr.col("provider_checkout_id")),
          expr.eq(expr.col("provider_checkout_id"), input.checkoutId),
        ),
      ),
    )
    .update({ provider_checkout_id: input.checkoutId, updated_at: new Date().toISOString() })
    .run();
  const linked = await db
    .table("payment_checkout")
    .select("provider_checkout_id")
    .where("id", row.id)
    .first<{ provider_checkout_id: string | null }>();
  if (linked?.provider_checkout_id !== input.checkoutId) throw new Error("Creem checkout association mismatch");
  const order = object(checkout.order);
  if (purchase.kind === "recurring" && purchase.trialDays && !entityId(order.transaction)) {
    return { checkout, product, trial: true as const };
  }
  const transactionId = entityId(order.transaction);
  if (typeof order.id !== "string" || typeof transactionId !== "string") throw new Error("Creem transaction is not ready");
  const transaction = await driver.getTransaction(transactionId);
  if (transaction.id !== transactionId || transaction.mode !== mode || transaction.status !== "paid" || entityId(transaction.order) !== order.id ||
    transaction.currency !== row.currency) throw new Error("Creem transaction does not match checkout");
  if (purchase.kind === "recurring" && purchase.trialDays) {
    if (transaction.amount_paid !== 0) throw new Error("Creem trial transaction is not free");
    return { checkout, product, trial: true as const };
  }
  if (transaction.amount_paid !== Number(row.amount)) throw new Error("Creem transaction does not match checkout");
  if (purchase.kind === "one_time") await recordChargeObservation(deps, { driver: "creem", account: settings.accountId, mode: settings.mode, checkoutId: row.id,
    providerChargeId: transactionId, amount: { amount: Number(row.amount), currency: row.currency }, status: "succeeded", completeCheckout: true });
  return { checkout, product, transaction, trial: false as const };
}
