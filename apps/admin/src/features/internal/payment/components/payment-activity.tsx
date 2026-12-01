import { PaymentEmpty } from "./payment-empty";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import { useComponentAgent } from "@admin/common/agent/components";
import { paymentFilterFields } from "./payment-filters";
import { emptyPaymentFilters, initialPaymentFilters, paymentFilterInput, supportsPaymentReconciliation, type PaymentFilters } from "../lib/filters";
import type { AppTableColumnDef } from "@admin/common/table";
import { PaymentStatus } from "./payment-status";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { PaymentNotifications } from "./payment-notifications";
import { PaymentStateStatistics } from "./payment-statistics";
import { toast } from "sonner";
import { paymentApi, type PaymentPage, type PaymentRecordKind, type PaymentSubscription } from "@admin/api/modules/payment";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { useT, msg } from "@admin/common/i18n";
import { usePaymentCurrency } from "../lib/use-payment-currency";
import { formatPaymentMoney } from "../lib/money";
import { paymentActivityAgent, type PaymentActivityRow as Row } from "./payment-activity-agent";

export type PaymentActivityKind = PaymentRecordKind;
const columns: Record<PaymentActivityKind, { key: string; label: string }[]> = {
  checkouts: [{ key: "id", label: msg("Checkout") }, { key: "provider_checkout_id", label: msg("Provider checkout") }, { key: "scope", label: msg("Provider account / mode") }, { key: "reference_id", label: msg("Reference") }, { key: "subject_id", label: msg("Payment subject") }, { key: "amount", label: msg("Amount") }, { key: "status", label: "Status" }, { key: "reconcile_error", label: msg("Reconciliation error") }, { key: "created_at", label: "Created" }],
  charges: [{ key: "id", label: msg("Charge") }, { key: "provider_charge_id", label: msg("Provider charge") }, { key: "scope", label: msg("Provider account / mode") }, { key: "checkout_id", label: msg("Checkout") }, { key: "amount", label: msg("Amount") }, { key: "refunded_amount", label: msg("Refunded") }, { key: "refund_reserved", label: msg("Reserved") }, { key: "status", label: "Status" }],
  refunds: [{ key: "id", label: msg("Refund") }, { key: "provider_refund_id", label: msg("Provider refund") }, { key: "scope", label: msg("Provider account / mode") }, { key: "charge_id", label: msg("Charge") }, { key: "amount", label: msg("Amount") }, { key: "status", label: "Status" }, { key: "created_at", label: "Created" }],
  subscriptions: [{ key: "id", label: msg("Subscription") }, { key: "provider_subscription_id", label: msg("Provider subscription") }, { key: "scope", label: msg("Provider account / mode") }, { key: "checkout_id", label: msg("Checkout") }, { key: "status", label: "Status" }, { key: "cancel_at_period_end", label: "Cancel at period end" }, { key: "trial_end", label: msg("Trial ends") }, { key: "current_period_end", label: msg("Period ends") }, { key: "reconcile_error", label: msg("Reconciliation error") }],
  operations: [{ key: "id", label: msg("Operation") }, { key: "scope", label: msg("Provider account / mode") }, { key: "kind", label: "Type" }, { key: "object_id", label: msg("Object") }, { key: "provider_idempotency_key", label: msg("Provider idempotency key") }, { key: "retry_until", label: msg("Safe retry until") }, { key: "status", label: "Status" }, { key: "error", label: msg("Error") }, { key: "created_at", label: "Created" }],
  webhooks: [{ key: "id", label: msg("Record ID") }, { key: "provider_event_id", label: "Event" }, { key: "scope", label: msg("Provider account / mode") }, { key: "event_type", label: "Type" }, { key: "status", label: "Status" }, { key: "error", label: msg("Error") }, { key: "created_at", label: "Received" }],
};

export function PaymentActivity({ kind }: { kind: PaymentActivityKind }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchParams, setSearchParams] = useSearchParams();
  const [filters, setFilters] = useState<PaymentFilters>(() => initialPaymentFilters(kind, searchParams.get("status"), searchParams.get("mode")));
  const statusParam = searchParams.get("status");
  const modeParam = searchParams.get("mode");
  useEffect(() => {
    const next = initialPaymentFilters(kind, statusParam, modeParam);
    setFilters((current) => ({ ...current, status: next.status, mode: next.mode }));
    setPage(1);
  }, [kind, statusParam, modeParam]);
  useEffect(() => { setFilters((current) => ({ ...current, reconciliation: "all" })); }, [kind]);
  const applyFilters = (values: PaymentFilters) => {
    setFilters(values);
    setPage(1);
    const next = new URLSearchParams(searchParams);
    const { status, mode } = values;
    if (status && status !== "all") next.set("status", status); else next.delete("status");
    if (mode === "test" || mode === "live") next.set("mode", mode); else next.delete("mode");
    const search = next.toString();
    if (search === searchParams.toString()) return;
    setSearchParams(next, { replace: true });
    return search ? `?${search}` : "";
  };
  const currency = usePaymentCurrency();
  const [selectedCheckout, setSelectedCheckout] = useState<string | null>(null);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const client = useQueryClient();
  const confirm = useConfirm();
  const listFilters = paymentFilterInput(supportsPaymentReconciliation(kind) ? filters : { ...filters, reconciliation: "all" }, pageSize);
  const query = useQuery({
    queryKey: ["internal", "payment", kind, page, listFilters],
    queryFn: () => paymentApi[kind](page, listFilters) as Promise<PaymentPage<Row>>,
  });
  useComponentAgent("detail", () => paymentActivityAgent({
    kind, filters, page, pageSize, rows: query.data?.items ?? [], total: query.data?.total ?? null,
    status: query.isPending ? "loading" : query.isError ? "error" : "ready", refreshing: query.isFetching,
    applyFilters, openCheckout: setSelectedCheckout,
  }));
  const drivers = useQuery({ queryKey: ["internal", "payment", "drivers"], queryFn: paymentApi.drivers, enabled: kind === "subscriptions" });
  const refresh = () => client.invalidateQueries({ queryKey: ["internal", "payment"] });
  const storageKey = (operation: string) => `sitenera.payment.operation:${operation}`;
  const keyFor = (operation: string) => { const name = storageKey(operation); let key = localStorage.getItem(name); if (!key) { key = crypto.randomUUID(); localStorage.setItem(name, key); } return key; };
  const cancel = useMutation({ mutationFn: async ({ subscription, when }: { subscription: PaymentSubscription; when: "now" | "period_end" }) => {
    const operation = `cancel:${subscription.id}:${when}`;
    const result = await paymentApi.cancel({ subscriptionId: subscription.id, when, idempotencyKey: keyFor(operation) });
    localStorage.removeItem(storageKey(operation)); return result;
  }, onSuccess: async () => { toast.success(t("Subscription updated.")); await refresh(); }, onError: (error) => toast.error(t(error instanceof Error ? error.message : msg("Cancellation failed."))) });
  const requestCancel = async (subscription: PaymentSubscription, when: "now" | "period_end") => {
    if (await confirm({ title: when === "now" ? msg("Cancel subscription now?") : msg("Cancel at the end of the period?"), description: msg("This sends a cancellation request to the payment provider."), confirmText: msg("Confirm cancellation"), variant: "destructive" })) cancel.mutate({ subscription, when });
  };
  const tableColumns = useMemo<AppTableColumnDef<Row>[]>(() => {
    const fields: AppTableColumnDef<Row>[] = columns[kind].map((column) => ({
      id: column.key,
      header: t(column.label),
      meta: { label: column.label },
      cell: ({ row }) => {
        const values = row.original as unknown as Record<string, unknown>;
        const value = column.key === "scope" ? `${row.original.driver} / ${row.original.account} / ${row.original.mode}` : values[column.key];
        if (["amount", "refunded_amount", "refund_reserved"].includes(column.key)) {
          return <span className="tabular-nums whitespace-nowrap">{typeof value === "number" && currency ? formatPaymentMoney(value, currency, undefined, typeof values.currency === "string" ? values.currency : currency) : "—"}</span>;
        }
        if (column.key === "status") return <PaymentStatus value={String(value ?? "")} />;
        const display = column.key === "cancel_at_period_end" ? (value ? t("Yes") : t("No")) : value === null || value === undefined || value === "" ? "—" : column.key === "reconcile_error" ? t(String(value)) : String(value);
        return <span className={column.key === "id" || column.key.endsWith("_id") || column.key === "scope" || column.key === "provider_idempotency_key" ? "font-mono text-xs" : undefined}>{display}</span>;
      },
    }));
    if (kind === "checkouts") fields.push({ id: "notifications", header: t("Actions"), meta: { label: "Actions", agentActions: true }, cell: ({ row }) => <Button size="sm" variant="outline" onClick={() => setSelectedCheckout(row.original.id)}>{t("Business notifications")}</Button> });
    if (kind === "subscriptions") fields.push({ id: "actions", header: t("Actions"), meta: { label: "Actions" }, cell: ({ row }) => {
      const subscription = row.original as PaymentSubscription;
      const supported = drivers.data?.find((driver) => driver.key === subscription.driver)?.capabilities.cancellation ?? [];
      if (["canceled", "ended"].includes(subscription.status) || !supported.length) return null;
      return <div className="flex gap-2">{supported.includes("period_end") && <Button size="sm" variant="outline" disabled={cancel.isPending || !!subscription.cancel_at_period_end} onClick={() => void requestCancel(subscription, "period_end")}>{t("Cancel at period end")}</Button>}{supported.includes("now") && <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => void requestCancel(subscription, "now")}>{t("Cancel now")}</Button>}</div>;
    } });
    return fields;
  // The mutations and confirmation callbacks use the current render's state.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, cancel.isPending, drivers.data, currency, t]);
  return <>
    <PaymentStateStatistics kind={kind} filters={listFilters} />
    {kind === "subscriptions" && drivers.isError && <PaymentEmpty error description={msg("Could not load payment settings.")} />}
    <AppDataView<PaymentFilters, Row> className="w-full min-w-0" filterForm={{ urlQuery: false, defaultValues: filters, fields: paymentFilterFields(kind), layout: { columns: { base: 1, md: 4 }, maxWidth: "full" }, onSubmit: (values) => { applyFilters(values); }, onReset: () => { applyFilters(emptyPaymentFilters); } }} toolbar={{ showFilterToggle: true, filterCount: Object.keys(listFilters).filter((key) => key !== "pageSize").length, right: <AppDataViewOptions columns={tableColumns} columnVisibility={columnVisibility} columnOrder={columnOrder} onColumnVisibilityChange={setColumnVisibility} onColumnOrderChange={setColumnOrder} /> }}
      table={{ data: query.data?.items ?? [], columns: tableColumns, getRowId: (row) => row.id, isLoading: query.isLoading, isError: query.isError, errorMessage: query.error instanceof Error ? t(query.error.message) : t("Could not load payment records."), emptyMessage: t("No records found."), columnVisibility, onColumnVisibilityChange: setColumnVisibility, columnOrder, onColumnOrderChange: setColumnOrder }}
      pagination={query.data?.items.length ? { total: query.data?.total ?? 0, page, totalPages: Math.max(1, query.data?.pageCount ?? 1), pageSize, pageSizeOptions: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size) => { setPageSize(size); setPage(1); } } : undefined} />

    <PageSheet open={selectedCheckout !== null} onOpenChange={(open) => { if (!open) setSelectedCheckout(null); }} title="Business notifications" description={msg("Payment status and business notification status are recorded separately.")} size="editor">
      {selectedCheckout && <PaymentNotifications checkoutId={selectedCheckout} />}
    </PageSheet>
  </>;
}

