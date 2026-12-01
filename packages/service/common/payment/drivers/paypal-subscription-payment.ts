import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { recordChargeObservation } from "../charge.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { matchesPayPalMoney } from "./paypal-money.ts";
import { reconcilePayPalSubscription } from "./paypal-subscription-reconcile.ts";
import { createPayPalDriver } from "./paypal.ts";

export async function reconcilePayPalSubscriptionPayment(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ settings: PaymentSourceSettings; saleId: string; expectedSubscriptionId?: string; fetch?: typeof fetch }>) {
  const driver = createPayPalDriver(input.settings, input.fetch ? { fetch: input.fetch } : {});
  const sale = await driver.getSale(input.saleId);
  if (sale.id !== input.saleId || typeof sale.billing_agreement_id !== "string" || !/^I-[A-Za-z0-9-]{1,62}$/.test(sale.billing_agreement_id) ||
    (input.expectedSubscriptionId !== undefined && sale.billing_agreement_id !== input.expectedSubscriptionId) ||
    !["completed", "partially_refunded", "refunded"].includes(String(sale.state))) throw new Error("Invalid PayPal subscription sale");
  const subscription = await reconcilePayPalSubscription(deps, { account: input.settings.accountId, mode: input.settings.mode, providerSubscriptionId: sale.billing_agreement_id, reader: driver });
  const db = orm(deps.database);
  const checkout = await db
    .table("payment_checkout")
    .select("amount", "currency")
    .where("id", subscription.checkoutId)
    .first<{ amount: number; currency: string }>();
  const amount = sale.amount && typeof sale.amount === "object" && !Array.isArray(sale.amount) ? sale.amount as Record<string, unknown> : {};
  if (!checkout || !matchesPayPalMoney({ currency_code: amount.currency, value: amount.total }, { amount: Number(checkout.amount), currency: checkout.currency })) throw new Error("PayPal sale amount mismatch");
  return recordChargeObservation(deps, { driver: "paypal", account: input.settings.accountId, mode: input.settings.mode, checkoutId: subscription.checkoutId,
    verifiedSubscriptionId: sale.billing_agreement_id, providerChargeId: `sale:${input.saleId}`, amount: { amount: Number(checkout.amount), currency: checkout.currency }, status: "succeeded", completeCheckout: true });
}
