import { paymentStatusLabel } from "../lib/status";
import { paymentStatuses, supportsPaymentReconciliation, type PaymentFilters } from "../lib/filters";
import type { FormFieldSchema } from "@admin/common/form/types";
import type { PaymentRecordKind } from "@admin/api/modules/payment";
import { msg } from "@admin/common/i18n";

export function paymentFilterFields(kind: PaymentRecordKind): FormFieldSchema<PaymentFilters>[] {
  return [
    { name: "status", label: "Status", type: "select", props: { clearable: false }, options: [{ label: msg("All"), value: "all" }, ...paymentStatuses[kind].map((status) => ({ label: paymentStatusLabel(status), value: status }))] },
    { name: "id", label: msg("Record ID"), type: "input" },
    { name: "account", label: msg("Provider account"), type: "input" },
    { name: "mode", label: "Mode", type: "select", props: { clearable: false }, options: [{ label: msg("All"), value: "all" }, { label: "Test", value: "test" }, { label: "Live", value: "live" }] },
    ...(supportsPaymentReconciliation(kind) ? [{ name: "reconciliation" as const, label: msg("Reconciliation"), type: "select" as const, props: { clearable: false }, options: [{ label: msg("All"), value: "all" }, { label: msg("Needs review"), value: "needed" }, { label: msg("No errors"), value: "clear" }] }] : []),
  ];
}
