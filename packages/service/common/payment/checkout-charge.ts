import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { recordChargeObservation } from "./charge.ts";

export async function reconcileStripeCheckoutCharge(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  account: string; mode: "test" | "live"; session: Readonly<Record<string, unknown>>;
  reader: Readonly<{ getPaymentIntent(id: string): Promise<Readonly<Record<string, unknown>>>; getCharge(id: string): Promise<Readonly<Record<string, unknown>>> }>;
}>): Promise<"succeeded" | "failed" | null> {
  const { session, reader } = input;
  if (session.mode !== "payment" || session.payment_intent == null) return null;
  if (typeof session.payment_intent !== "string" || !session.metadata || typeof session.metadata !== "object" ||
    !("checkout_id" in session.metadata) || typeof session.metadata.checkout_id !== "string") throw new Error("Invalid checkout payment intent");
  const db = orm(deps.database);
  const row = await db
    .table("payment_checkout")
    .select("id", "amount", "currency")
    .where("id", session.metadata.checkout_id)
    .where("driver", "stripe")
    .where("account", input.account)
    .where("mode", input.mode)
    .where("provider_checkout_id", session.id)
    .first<{ id: string; amount: number; currency: string }>();
  if (!row) throw new Error("Payment intent does not match checkout");
  const intent = await reader.getPaymentIntent(session.payment_intent);
  if (intent.id !== session.payment_intent || intent.livemode !== (input.mode === "live") || intent.amount !== Number(row.amount) ||
    intent.currency !== row.currency.toLowerCase() || !intent.metadata || typeof intent.metadata !== "object" ||
    !("checkout_id" in intent.metadata) || intent.metadata.checkout_id !== row.id) throw new Error("Payment intent does not match checkout");
  if (intent.latest_charge == null) return null;
  if (typeof intent.latest_charge !== "string") throw new Error("Invalid payment charge");
  const charge = await reader.getCharge(intent.latest_charge);
  if (charge.id !== intent.latest_charge || charge.livemode !== (input.mode === "live") || charge.payment_intent !== intent.id ||
    charge.amount !== Number(row.amount) || charge.currency !== row.currency.toLowerCase()) throw new Error("Payment charge does not match checkout");
  if (charge.status !== "succeeded" && charge.status !== "failed") return null;
  if (charge.status === "succeeded" && (intent.status !== "succeeded" || intent.amount_received !== Number(row.amount) ||
    charge.paid !== true || charge.captured !== true || charge.amount_captured !== Number(row.amount))) return null;
  await recordChargeObservation(deps, { driver: "stripe", account: input.account, mode: input.mode, checkoutId: row.id,
    providerChargeId: intent.latest_charge, amount: { amount: Number(row.amount), currency: row.currency }, status: charge.status,
    ...(charge.status === "succeeded" ? { completeCheckout: true } : {}) });
  return charge.status;
}
