import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Money } from "../contracts.ts";
import { matchesWaffoMoney } from "./waffo-money.ts";

export class WaffoPaymentEvidenceError extends Error {
  constructor() { super("Waffo charged amount requires reconciliation"); this.name = "WaffoPaymentEvidenceError"; }
}

export async function waffoBusinessEventId(eventType: string, eventId: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([eventType, eventId]))));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyKnownWaffoPaymentEvidence(database: Database, input: Readonly<{ account: string; mode: "test" | "live"; eventType: "order.completed" | "subscription.payment_succeeded"; paymentId: string; checkoutId: string; amount: Money }>) {
  const key = await waffoBusinessEventId(input.eventType, input.paymentId);
  const db = orm(database);
  const event = await db
    .table("payment_webhook")
    .select("payload")
    .where("driver", "waffo")
    .where("account", input.account)
    .where("mode", input.mode)
    .where("provider_event_id", key)
    .where("event_type", input.eventType)
    .first<{ payload: string }>();
  if (!event) throw new WaffoPaymentEvidenceError();
  const data: unknown = JSON.parse(event.payload);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid Waffo payment evidence");
  const payload = data as Record<string, unknown>;
  if (payload.paymentId !== input.paymentId || payload.checkoutId !== input.checkoutId || payload.currency !== input.amount.currency ||
    !matchesWaffoMoney(payload.chargedAmount, input.amount)) throw new WaffoPaymentEvidenceError();
}
