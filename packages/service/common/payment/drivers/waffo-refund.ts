import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { recordRefundObservation } from "../refund.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { createWaffoDriver } from "./waffo.ts";
import { matchesWaffoMoney } from "./waffo-money.ts";

const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const validId = (value: unknown, prefix: string): value is string => typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9]{22}$`).test(value);
export const validWaffoRefundId = (value: unknown): value is string => typeof value === "string" && /^(?:REF|RFD)_[A-Za-z0-9]{22}$/.test(value);

export async function reconcileWaffoRefund(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  settings: PaymentSourceSettings; refundId: string; paymentId?: string; eventId?: string; eventType?: string; eventAmount?: string; eventCurrency?: string; fetch?: typeof fetch;
}>) {
  const db = orm(deps.database);
  const row = await db
    .table("payment_refund")
    .as("r")
    .project(
      expr.col("r.id"),
      expr.col("r.account"),
      expr.col("r.mode"),
      expr.col("r.amount"),
      expr.col("r.currency"),
      expr.col("r.provider_refund_id"),
      expr.col("c.provider_charge_id"),
      expr.col("c.checkout_id"),
    )
    .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
    .where(
      expr.all(expr.eq(expr.col("r.id"), input.refundId), expr.eq(expr.col("r.driver"), "waffo")),
    )
    .first<{
      id: string;
      account: string;
      mode: string;
      amount: number;
      currency: string;
      provider_refund_id: string | null;
      provider_charge_id: string;
      checkout_id: string;
    }>();
  if (!row || row.account !== input.settings.accountId || row.mode !== input.settings.mode || (input.paymentId && input.paymentId !== row.provider_charge_id)) throw new Error("Waffo refund association mismatch");
  const amount = { amount: Number(row.amount), currency: row.currency };
  if ((input.eventAmount !== undefined && !matchesWaffoMoney(input.eventAmount, amount)) || (input.eventCurrency !== undefined && input.eventCurrency !== row.currency)) throw new Error("Waffo refund amount mismatch");
  const driver = createWaffoDriver(input.settings, input.fetch ? { fetch: input.fetch } : {});
  const data = await driver.query<{ refundTickets: unknown; refunds: unknown }>(`query ($ref: String!) {
    refundTickets(filter: { refundTicketMerchantExternalId: { eq: $ref } }, limit: 2) { id paymentId status refundTicketMerchantExternalId versionData { requestedAmount { currency amount } } }
    refunds(filter: { refundTicketMerchantExternalId: { eq: $ref } }, limit: 100) { id paymentId ticketId status orderMerchantExternalId refundTicketMerchantExternalId pspAmountDetails { currency amount } }
  }`, { ref: row.id });
  if (!Array.isArray(data.refundTickets) || data.refundTickets.length !== 1 || !Array.isArray(data.refunds) || data.refunds.length >= 100) throw new Error("Waffo refund ticket is unavailable or results are incomplete");
  const ticket = obj(data.refundTickets[0]), requested = obj(obj(ticket.versionData).requestedAmount);
  if (!validId(ticket.id, "TKT") || (row.provider_refund_id && row.provider_refund_id !== ticket.id) || ticket.refundTicketMerchantExternalId !== row.id ||
    ticket.paymentId !== row.provider_charge_id || requested.currency !== row.currency || !matchesWaffoMoney(requested.amount, amount)) throw new Error("Waffo refund ticket mismatch");
  const refunds = data.refunds.map(obj);
  if (refunds.some((item) => !validWaffoRefundId(item.id) || item.paymentId !== row.provider_charge_id || item.ticketId !== ticket.id || item.orderMerchantExternalId !== row.checkout_id || item.refundTicketMerchantExternalId !== row.id)) throw new Error("Waffo refund association mismatch");
  if (input.eventId) {
    const event = refunds.find((item) => item.id === input.eventId);
    if (!event || (input.eventType === "refund.succeeded" && event.status !== "succeeded") || (input.eventType === "refund.failed" && event.status !== "failed")) throw new Error("Waffo refund event mismatch");
  }
  const successes = refunds.filter((item) => item.status === "succeeded");
  if (successes.length > 1) throw new Error("Waffo refund is ambiguous");
  let status: "pending" | "succeeded" | "failed" = "pending";
  if (successes.length === 1) {
    const actual = obj(successes[0]?.pspAmountDetails);
    const signedMatch = input.eventType === "refund.succeeded" && input.eventId === successes[0]?.id && input.eventCurrency === row.currency &&
      input.eventAmount !== undefined && matchesWaffoMoney(input.eventAmount, amount);
    if ((actual.amount === undefined || actual.amount === null) ? !signedMatch : actual.currency !== row.currency || !matchesWaffoMoney(actual.amount, amount)) throw new Error("Waffo refund amount mismatch");
    status = "succeeded";
  } else if (!["pending", "under_review", "approved", "processing", "rejected", "returned", "failed", "cancelled", "succeeded"].includes(String(ticket.status))) throw new Error("Invalid Waffo refund status");
  await recordRefundObservation(deps, { refundId: row.id, providerRefundId: ticket.id, status });
  return { status };
}
