import type { PaymentRecordKind, PaymentStatistics } from "@admin/api/modules/payment";
import { categoryCountDataset } from "@admin/common/report/category";
import { msg } from "@admin/common/i18n";
import type { ReportData, ReportMetric, ReportStatus } from "@admin/common/report/types";

export const paymentRecordLabels: Readonly<Record<PaymentRecordKind, string>> = {
  checkouts: msg("Checkouts"),
  charges: msg("Charges"),
  refunds: msg("Refunds"),
  subscriptions: msg("Subscriptions"),
  webhooks: msg("Notifications"),
  operations: msg("Operations"),
};
const recordKinds = Object.keys(paymentRecordLabels) as PaymentRecordKind[];
export const paymentAttentionIds = [
  "failedCharges", "uncertainOperations", "refundsAwaitingConfirmation", "webhookRetries",
  "webhooksNeedingReview", "recordsNeedingReconciliation",
] as const;

const count = { kind: "count" } as const;
const money = { kind: "money", currency: { from: "row" }, scale: "minor" } as const;
const statusMetrics: readonly ReportMetric[] = [
  { id: "charges", label: msg("Successful charges"), unit: count },
  { id: "refunds", label: msg("Successful refunds"), unit: count },
  { id: "activeSubscriptions", label: msg("Active subscriptions"), unit: count },
  { id: "trialSubscriptions", label: msg("Trial subscriptions"), unit: count },
  { id: "received", label: msg("Received amount"), unit: money },
  { id: "refunded", label: msg("Refunded"), unit: money },
  { id: "retained", label: msg("Retained amount"), unit: money },
  { id: "reserved", label: msg("Reserved"), unit: money },
  { id: "records", label: msg("Records"), unit: count },
  { id: "failedCharges", label: msg("Failed charges"), unit: count },
  { id: "uncertainOperations", label: msg("Uncertain operations"), unit: count },
  { id: "refundsAwaitingConfirmation", label: msg("Refunds awaiting confirmation"), unit: count },
  { id: "webhookRetries", label: msg("Webhook retries"), unit: count },
  { id: "webhooksNeedingReview", label: msg("Webhooks needing review"), unit: count },
  { id: "recordsNeedingReconciliation", label: msg("Records needing reconciliation"), unit: count },
];

export function paymentTotal(report: PaymentStatistics, kind: PaymentRecordKind, statuses?: readonly string[]) {
  return (report.groups[kind] ?? []).filter((row) => !statuses || statuses.includes(row.status)).reduce((sum, row) => sum + row.count, 0);
}

export function paymentStatusReport(report: PaymentStatistics | undefined, mode: "test" | "live", status: ReportStatus, refreshing: boolean): ReportData {
  return {
    id: "payment-status", source: report, title: msg("Payment records"), scope: { mode }, status, refreshing,
    metrics: statusMetrics,
    summary: report ? {
      charges: paymentTotal(report, "charges", ["succeeded"]),
      refunds: paymentTotal(report, "refunds", ["succeeded"]),
      activeSubscriptions: paymentTotal(report, "subscriptions", ["active"]),
      trialSubscriptions: paymentTotal(report, "subscriptions", ["trialing"]),
      failedCharges: paymentTotal(report, "charges", ["failed"]),
      uncertainOperations: paymentTotal(report, "operations", ["unknown"]),
      refundsAwaitingConfirmation: paymentTotal(report, "refunds", ["pending", "unknown"]),
      webhookRetries: paymentTotal(report, "webhooks", ["retry"]),
      webhooksNeedingReview: paymentTotal(report, "webhooks", ["needs_reconciliation"]),
      recordsNeedingReconciliation: (["checkouts", "subscriptions"] as const).reduce(
        (total, kind) => total + (report.groups[kind] ?? []).reduce((sum, row) => sum + row.review, 0), 0,
      ),
    } : {},
    datasets: [
      {
        id: "funds-by-currency", dimension: { kind: "category", label: msg("Currency") },
        metricIds: ["received", "refunded", "retained", "reserved"],
        rows: (report?.money ?? []).map(({ mode, currency, received, refunded, reserved }) => ({
          key: `${mode}:${currency}`, label: currency, currency,
          values: { received, refunded, reserved, retained: received === null || refunded === null ? null : received - refunded },
        })),
      },
      {
        id: "provider-charges", dimension: { kind: "category", label: msg("Payment provider") },
        metricIds: ["charges"],
        rows: (report?.providers ?? []).map(({ driver, count }) => ({ key: driver, values: { charges: count } })),
      },
      categoryCountDataset("records-by-kind", msg("Payment records"), "records", report ? recordKinds.map((kind) => ({
        key: kind, label: paymentRecordLabels[kind], count: paymentTotal(report, kind),
      })) : [], "All records by kind in the selected payment environment."),
      ...recordKinds.map((kind) => categoryCountDataset(
        `${kind}-by-status`, paymentRecordLabels[kind], "records",
        (report?.groups[kind] ?? []).map(({ status, count }) => ({ key: status, count })),
        "Current record states in the selected payment environment.",
      )),
    ],
  };
}

export function paymentTrendReport(report: PaymentStatistics, mode: "test" | "live", refreshing: boolean): ReportData {
  const byDay = new Map(report.trend.map(({ day, kind, count }) => [`${day}:${kind}`, count]));
  const rows = Array.from({ length: 30 }, (_, index) => {
    const day = new Date(Date.parse(`${report.from}T00:00:00Z`) + index * 86400000).toISOString().slice(0, 10);
    return { key: day, label: day.slice(5), values: { charges: byDay.get(`${day}:charges`) ?? 0, refunds: byDay.get(`${day}:refunds`) ?? 0 } };
  });
  return {
    id: "payment-activity", source: report, title: msg("Payment activity"),
    scope: { mode, range: { from: report.from, to: report.to, timeZone: "UTC" } },
    status: "ready", refreshing,
    metrics: statusMetrics.slice(0, 2),
    summary: {},
    datasets: [{
      id: "daily-payments", dimension: { kind: "time", grain: "day", timeZone: "UTC" },
      metricIds: ["charges", "refunds"], rows,
    }],
  };
}
