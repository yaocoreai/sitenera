import { z } from "zod";
import type { AssistantJsonObject } from "@admin/api/modules/ai";
import type { PaymentCharge, PaymentCheckout, PaymentOperation, PaymentRecordKind, PaymentRefund, PaymentSubscription, PaymentWebhook } from "@admin/api/modules/payment";
import { recordListDetailsAgent } from "@admin/common/agent/record-details";
import { definePageAction, type PageAgent } from "@admin/common/agent/runtime";
import { paymentFilterSchema, type PaymentFilters } from "../lib/filters.ts";

export type PaymentActivityRow = PaymentCheckout | PaymentCharge | PaymentRefund | PaymentSubscription | PaymentWebhook | PaymentOperation;

function recordFields(row: PaymentActivityRow): AssistantJsonObject {
  if ("provider_checkout_id" in row) return {
    providerCheckoutId: row.provider_checkout_id, subjectKind: row.subject_kind, subjectId: row.subject_id,
    referenceKind: row.reference_kind, referenceId: row.reference_id, amountMinor: row.amount, currency: row.currency,
    needsReconciliation: row.reconcile_error !== null,
  };
  if ("provider_charge_id" in row) return {
    providerChargeId: row.provider_charge_id, checkoutId: row.checkout_id, currency: row.currency,
    amountMinor: row.amount, refundedMinor: row.refunded_amount, reservedMinor: row.refund_reserved,
  };
  if ("provider_refund_id" in row) return {
    providerRefundId: row.provider_refund_id, chargeId: row.charge_id, amountMinor: row.amount, currency: row.currency,
  };
  if ("provider_subscription_id" in row) return {
    providerSubscriptionId: row.provider_subscription_id, checkoutId: row.checkout_id,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end), periodEnd: row.current_period_end, trialEnd: row.trial_end,
    needsReconciliation: row.reconcile_error !== null,
  };
  if ("provider_event_id" in row) return {
    providerEventId: row.provider_event_id, eventType: row.event_type, hasError: Boolean(row.error),
  };
  return { operation: row.kind, objectId: row.object_id, retryUntil: row.retry_until, hasError: Boolean(row.error) };
}

type ActivityState = {
  kind: PaymentRecordKind;
  rows: readonly PaymentActivityRow[];
  filters: PaymentFilters;
  page: number;
  pageSize: number;
  total: number | null;
  status: "loading" | "error" | "ready";
  refreshing: boolean;
  applyFilters: (filters: PaymentFilters) => string | undefined;
  openCheckout: (id: string) => void;
};

export function paymentActivityAgent({ kind, rows, filters, page, pageSize, total, status, refreshing, applyFilters, openCheckout }: ActivityState): PageAgent {
  const visibleRows = status === "ready" ? rows : [];
  const context = { recordType: `payment-${kind}`, surface: "list", filters, page, pageSize, status, refreshing };
  return {
    context,
    actions: {
      ...(kind === "checkouts" && visibleRows.length ? recordListDetailsAgent("payment-checkouts", visibleRows, openCheckout).actions : {}),
      inspect: definePageAction({
        readOnly: true,
        description: "Read applied filters, page, load state, visible row count, and the total number of matches once loaded.",
        input: z.strictObject({}),
        run: () => ({ status: "ok", output: {
          ...context, visibleCount: visibleRows.length, total: status === "ready" ? total : null,
        } }),
      }),
      setFilters: definePageAction({
        interfaceOnly: true,
        description: "Apply payment list filters and return to page 1. Omitted fields keep their applied values. Use all for an unfiltered choice or an empty string to clear an ID or account. Inspect the list again after applying.",
        input: paymentFilterSchema(kind),
        run: (patch) => {
          const requestedFilters = { ...filters, ...patch };
          const followQuery = applyFilters(requestedFilters);
          return { status: "ok", output: { requestedFilters, requestedPage: 1 }, followQuery };
        },
      }),
      readRecord: definePageAction({
        readOnly: true,
        description: "Read the status, provider scope, related IDs, and relevant payment fields for a visible record ID. Amounts are in the source currency's minor units.",
        input: z.strictObject({ recordId: z.string().min(1).max(256) }),
        run: ({ recordId }) => {
          const row = visibleRows.find(({ id }) => id === recordId);
          if (!row) return { status: "unavailable" };
          return { status: "ok", output: {
            id: row.id, status: row.status, driver: row.driver, account: row.account, mode: row.mode,
            createdAt: row.created_at, ...recordFields(row),
          } };
        },
      }),
    },
  };
}
