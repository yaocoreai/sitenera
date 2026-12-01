import { PaymentEmpty } from "../components/payment-empty";
import { PaymentPageShell } from "../components/payment-page-shell";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { AppReport, MetricGrid, ReportTable, TrendChart } from "@admin/common/report";
import { paymentAttentionIds, paymentRecordLabels, paymentStatusReport, paymentTotal, paymentTrendReport } from "../lib/report";
import { paymentApi, type PaymentStatistics, type PaymentRecordKind } from "@admin/api/modules/payment";
import { readPaymentOverviewAgentView } from "@admin/common/agent/views";
import { t, msg } from "@admin/common/i18n";
import { paymentStatusLabel } from "../lib/status";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { formatCompactCount } from "@admin/common/utils/format";
import { PaymentFailures } from "../components/payment-failures";

const statusLabel = paymentStatusLabel;
export default function PaymentOverviewPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const mode = readPaymentOverviewAgentView(searchParams);
  const query = useQuery({ queryKey: ["internal", "payment", "statistics", mode], queryFn: () => paymentApi.statistics({ mode }) });
  const visibleStatistics = query.isError ? undefined : query.data;
  const modeSwitcher = <TabsList aria-label={t("Mode")}><TabsTrigger value="live">{t("Live")}</TabsTrigger><TabsTrigger value="test">{t("Test")}</TabsTrigger></TabsList>;
  return <Tabs value={mode} onValueChange={(next) => {
    const updated = new URLSearchParams(searchParams);
    if (next === "test") updated.set("mode", "test"); else updated.delete("mode");
    setSearchParams(updated, { replace: true });
  }}><PaymentPageShell title="Overview" description={msg("Review payment activity and manage payment settings.")} headerActions={modeSwitcher}><div className="w-full min-w-0 space-y-5">
    <AppReport report={paymentStatusReport(visibleStatistics, mode, query.isError ? "error" : visibleStatistics ? "ready" : "loading", query.isFetching)}>
      {query.isError ? <PaymentEmpty error description={msg("Could not load payment statistics.")} /> : visibleStatistics ? <OverviewBody report={visibleStatistics} mode={mode} refreshing={query.isFetching} /> : <p className="text-sm text-muted-foreground">{t("Loading report...")}</p>}
    </AppReport>
    <PaymentFailures />
  </div></PaymentPageShell></Tabs>;
}

function OverviewBody({ report, mode, refreshing }: { report: PaymentStatistics; mode: "test" | "live"; refreshing: boolean }) {
  const total = (kind: PaymentRecordKind, statuses?: string[]) => paymentTotal(report, kind, statuses);
  return <>
    <MetricGrid metricIds={["charges", "refunds", "activeSubscriptions", "trialSubscriptions"]}
      className="@sm:grid-cols-2 @3xl:grid-cols-4" hints={{ trialSubscriptions: t("Trials do not create a charge.") }} />
    <ReportTable title={t("Funds by currency")} description={t("Retained amount is charges minus refunds, before fees and taxes; it is not a payout balance.")}
      datasetId="funds-by-currency" dimensionLabel={t("Currency")} metricIds={["received", "refunded", "retained", "reserved"]}
      empty={t("No confirmed charges.")} />
    <AppReport report={paymentTrendReport(report, mode, refreshing)}>
      <TrendChart variant="area" title={t("Payment activity")} description={t("Last 30 days (UTC), by record creation date and current successful status.")}
        datasetId="daily-payments" metricIds={["charges", "refunds"]} empty={t("No records found.")} />
    </AppReport>
    <section className="space-y-3" aria-label={t("Needs attention")}>
      <div><h2 className="text-base font-semibold">{t("Needs attention")}</h2><p className="text-sm text-muted-foreground">{t("Uncertain funds and processing failures require review.")}</p></div>
      <MetricGrid metricIds={paymentAttentionIds} className="@sm:grid-cols-2 @3xl:grid-cols-3" />
    </section>
    <PaymentSummaryCard title={msg("Payment records")} description={msg("Current status across all records in the selected environment.")} items={(Object.entries(paymentRecordLabels) as [PaymentRecordKind, string][]).map(([kind, label]) => ({
        key: kind, label, value: total(kind), href: `/internal/payment/${kind}?mode=${mode}`,
        details: report.groups[kind]?.map((row) => <Link key={row.status} className="hover:underline" to={`/internal/payment/${kind}?mode=${mode}&status=${row.status}`}>{statusLabel(row.status)} {formatCompactCount(row.count)}</Link>),
      }))} />
    <ReportTable title={t("Successful charges by provider")} description={t("All-time successful charge counts by provider in the selected environment.")}
      datasetId="provider-charges" dimensionLabel={t("Payment provider")} metricIds={["charges"]} empty={t("No confirmed charges.")} />
  </>;
}


type SummaryItem = { key: string; label: string; value: number; href?: string; details?: ReactNode };

function PaymentSummaryCard({ title, description, items }: { title: string; description: string; items: SummaryItem[] }) {
  return <Card className="h-full">
    <CardHeader><CardTitle>{t(title)}</CardTitle><CardDescription>{t(description)}</CardDescription></CardHeader>
    <CardContent className="grid flex-1 auto-rows-fr grid-cols-2 gap-5 xl:grid-cols-3">
      {items.map((item) => <div key={item.key} className="flex min-w-0 flex-col">
        <p className="text-sm text-muted-foreground">{item.href ? <Link className="hover:underline" to={item.href}>{t(item.label)}</Link> : t(item.label)}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{item.href ? <Link className="hover:underline" to={item.href}>{formatCompactCount(item.value)}</Link> : formatCompactCount(item.value)}</p>
        <div className="mt-2 flex min-h-4 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">{item.details}</div>
      </div>)}
    </CardContent>
  </Card>;
}
