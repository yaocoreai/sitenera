import { z } from "zod";
import type { PaymentListFilters, PaymentRecordKind } from "@admin/api/modules/payment";

export type PaymentFilters = { status: string; mode: string; account: string; id: string; reconciliation: string };
export const emptyPaymentFilters: PaymentFilters = { status: "all", mode: "all", account: "", id: "", reconciliation: "all" };

export const paymentStatuses: Record<PaymentRecordKind, readonly string[]> = {
  checkouts: ["creating", "open", "completed", "expired", "failed", "unknown"],
  charges: ["pending", "succeeded", "failed"],
  refunds: ["pending", "succeeded", "failed", "unknown"],
  subscriptions: ["pending", "trialing", "active", "past_due", "paused", "canceled", "ended"],
  webhooks: ["received", "retry", "processed", "needs_reconciliation"],
  operations: ["pending", "succeeded", "failed", "unknown"],
};
export function initialPaymentFilters(kind: PaymentRecordKind, status: string | null, mode: string | null = null): PaymentFilters {
  return { ...emptyPaymentFilters, status: status && paymentStatuses[kind].includes(status) ? status : "all", mode: mode === "test" || mode === "live" ? mode : "all" };
}
export function supportsPaymentReconciliation(kind: PaymentRecordKind) {
  return kind === "checkouts" || kind === "subscriptions";
}

export function paymentFilterSchema(kind: PaymentRecordKind): z.ZodType<Partial<PaymentFilters>> {
  const schema = z.strictObject({
    status: z.enum(["all", ...paymentStatuses[kind]]).optional(),
    mode: z.enum(["all", "test", "live"]).optional(),
    id: z.string().trim().max(255).optional(),
    account: z.string().trim().max(255).optional(),
  });
  return supportsPaymentReconciliation(kind) ? schema.extend({ reconciliation: z.enum(["all", "needed", "clear"]).optional() }) : schema;
}

export function paymentFilterInput(filters: PaymentFilters, pageSize: number): PaymentListFilters {
  return { pageSize, ...(filters.status !== "all" && filters.status ? { status: filters.status } : {}), ...(filters.mode === "test" || filters.mode === "live" ? { mode: filters.mode } : {}), ...(filters.account.trim() ? { account: filters.account.trim() } : {}), ...(filters.id.trim() ? { id: filters.id.trim() } : {}), ...(filters.reconciliation === "needed" || filters.reconciliation === "clear" ? { reconciliation: filters.reconciliation } : {}) };
}
