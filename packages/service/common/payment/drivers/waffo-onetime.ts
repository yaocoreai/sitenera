import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { recordChargeObservation } from "../charge.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { matchesWaffoMoney } from "./waffo-money.ts";
import { createWaffoDriver } from "./waffo.ts";
import { verifyKnownWaffoPaymentEvidence } from "./waffo-payment-evidence.ts";

const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const validId = (value: unknown, prefix: string): value is string => typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9]{22}$`).test(value);

export async function reconcileWaffoOneTime(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  settings: PaymentSourceSettings; checkoutId: string; orderId: string; paymentId?: string; eventAmount?: string; eventCurrency?: string; fetch?: typeof fetch;
}>) {
  const db = orm(deps.database);
  const checkout = await db
    .table("payment_checkout")
    .select("id", "amount", "currency", "purchase_snapshot")
    .where("id", input.checkoutId)
    .where("driver", "waffo")
    .where("account", input.settings.accountId)
    .where("mode", input.settings.mode)
    .first<{ id: string; amount: number; currency: string; purchase_snapshot: string }>();
  if (!checkout || obj(JSON.parse(checkout.purchase_snapshot)).kind !== "one_time" || !validId(input.orderId, "ORD")) throw new Error("Waffo checkout mismatch");
  const amount = { amount: Number(checkout.amount), currency: checkout.currency };
  if ((input.eventCurrency !== undefined && input.eventCurrency !== checkout.currency) || (input.eventAmount !== undefined && !matchesWaffoMoney(input.eventAmount, amount))) throw new Error("Waffo payment amount mismatch");
  const driver = createWaffoDriver(input.settings, input.fetch ? { fetch: input.fetch } : {});
  const result = await driver.query<{ onetimeOrder: unknown }>(`query ($id: String!) { onetimeOrder(id: $id) { id status testMode orderMerchantExternalId store { id } priceSnapshot { currency total } onetimeProduct { id } productVersion { metadata } payments { id status amountDetails { amount currency } } } }`, { id: input.orderId });
  const order = obj(result.onetimeOrder), snapshot = obj(order.priceSnapshot), metadata = obj(obj(order.productVersion).metadata), payments = Array.isArray(order.payments) ? order.payments : [];
  if (order.id !== input.orderId || !["completed", "paid"].includes(String(order.status)) || order.testMode !== (input.settings.mode === "test") || order.orderMerchantExternalId !== checkout.id ||
    obj(order.store).id !== input.settings.options?.storeId || !validId(obj(order.onetimeProduct).id, "PROD") || metadata.checkoutId !== checkout.id ||
    snapshot.currency !== checkout.currency || !matchesWaffoMoney(snapshot.total, amount)) throw new Error("Waffo order mismatch");
  const matched = payments.map(obj).filter((payment) => payment.status === "succeeded" && (!input.paymentId || payment.id === input.paymentId));
  if (matched.length !== 1 || !validId(matched[0]?.id, "PAY")) throw new Error("Waffo payment is unavailable or ambiguous");
  const actual = obj(matched[0].amountDetails);
  if (actual.currency !== checkout.currency || !matchesWaffoMoney(actual.amount, amount)) throw new Error("Waffo payment amount mismatch");
  await verifyKnownWaffoPaymentEvidence(deps.database, { account: input.settings.accountId, mode: input.settings.mode, eventType: "order.completed", paymentId: matched[0].id, checkoutId: checkout.id, amount });
  await recordChargeObservation(deps, { driver: "waffo", account: input.settings.accountId, mode: input.settings.mode, checkoutId: checkout.id, providerChargeId: matched[0].id,
    amount, status: "succeeded", completeCheckout: true });
  await db
    .table("payment_checkout")
    .where("id", checkout.id)
    .where("driver", "waffo")
    .where("account", input.settings.accountId)
    .where("mode", input.settings.mode)
    .where("status", "completed")
    .update({ reconcile_error: null })
    .run();
}
