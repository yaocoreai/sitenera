import { HealthScoreRing } from "../../components/health-score-ring";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, RefreshCw } from "lucide-react";
import { Link } from "react-router";
import { seoAuditApi } from "@admin/api/modules/seo-audit";
import { reportQueryStatus, useReportAgent, type ReportMetric } from "@admin/common/report";
import { t as t } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { formatCompactCount } from "@admin/common/utils/format";
import { cn } from "@admin/common/utils/style";
import { useAuditErrorToast } from "../../seo-audit/use-audit-error-toast";
import { auditStatusLabel, siteAuditReportInput, useAuditOverviewWithFeedback } from "../../seo-audit/summary";
import { auditReportData } from "../../seo-audit/report-agent";
import { configurationRow } from "../lib/configuration-health";

const metrics: readonly ReportMetric[] = [
  { id: "healthScore", label: "Site health score", unit: { kind: "ratio" } },
  { id: "applicable", label: "Applicable configuration checks", unit: { kind: "count" } },
  { id: "passed", label: "Passed", unit: { kind: "count" } },
  { id: "issues", label: "Configuration issues", unit: { kind: "count" } },
  { id: "off", label: "Not applicable or disabled", unit: { kind: "count" } },
];

export function SiteHealthPanel() {
  const query = useQuery({ queryKey: ["cms", "site", "health"], queryFn: seoAuditApi.configuration, refetchOnWindowFocus: true });
  const audit = useAuditOverviewWithFeedback();
  useAuditErrorToast("site-health-configuration", query.error?.message);
  const run = audit.data?.current;
  const auditInput = siteAuditReportInput(audit);
  const auditReport = auditReportData(auditInput.agent, auditInput);
  useReportAgent(auditReport);
  const findings = (auditReport.summary.issues ?? 0) + (auditReport.summary.reviewFindings ?? 0);
  const auditStatus = auditStatusLabel(audit);
  const checks = (query.data ?? []).map((check) => ({ ...configurationRow(check), key: check.key, state: check.status }))
    .sort((a, b) => b.count - a.count);
  const issues = checks.reduce((sum, check) => sum + check.count, 0);
  const applicable = query.data?.filter(check => check.status !== "off").length ?? 0;
  const passed = applicable - issues;
  const score = applicable ? Math.round(100 * passed / applicable) : null;
  useReportAgent({
    id: "site-configuration-health", title: "Site configuration health", source: query.data,
    status: reportQueryStatus(query), refreshing: query.isFetching,
    notes: [
      "Configuration checks apply to the site configured in the current Service.",
      "The score is passed checks divided by applicable checks, rounded to a whole percentage point. Disabled or inapplicable checks are excluded from the score.",
    ],
    metrics,
    summary: query.data ? { healthScore: score === null ? null : score / 100, applicable, passed, issues, off: query.data.length - applicable } : {},
    datasets: [{
      id: "configuration-checks", title: "Configuration checks", dimension: { kind: "category", label: "Check" },
      metricIds: ["passed", "issues", "off"],
      rows: checks.map(({ key, label, count, state }) => ({
        key, label, values: { passed: Number(state === "healthy"), issues: count, off: Number(state === "off") },
      })),
    }],
  });
  return <section className="mx-auto w-full max-w-xl space-y-3">
    <HealthScoreRing label={t("Site health score")} score={score} progress={score} progressLabel={t("Site health score")}
      caption={score == null ? undefined : t("{passed}/{total} passed", { passed, total: applicable })} />
    <div className="flex items-end justify-between gap-3">
      <h2 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold">
        {t("Audit checks")}
        {issues > 0 && <span className="text-sm font-medium tabular-nums text-destructive dark:text-red-400">
          {t("Configuration issues: {count}", { count: issues })}
        </span>}
      </h2>
      <Button variant="outline" size="icon" disabled={query.isFetching || audit.isFetching} onClick={() => void Promise.all([query.refetch(), audit.refetch()])}
        aria-label={t("Refresh results")} title={t("Refresh results")}><RefreshCw className={cn("size-4", (query.isFetching || audit.isFetching) && "motion-safe:animate-spin")} /></Button>
    </div>
    {query.isLoading && <p className="text-sm text-muted-foreground">{t("Loading report...")}</p>}
    <div className="divide-y rounded-lg border">
      <Link to="/cms/seo?view=audit" className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50 focus-visible:outline-primary">
        <span className="min-w-0 flex-1">{t("SEO audit")}</span>
        <span className={cn("text-xs text-muted-foreground", (audit.isError || run?.state === "failed") && "text-destructive dark:text-red-400")}>{t(auditStatus)}</span>
        {findings > 0 && <span className="font-medium tabular-nums text-destructive dark:text-red-400"
          aria-label={t("Findings: {count}", { count: findings })}>{formatCompactCount(findings)}</span>}
        <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
      </Link>
      {checks.map(check => (
        <Link key={check.key} to={check.to} className={cn("flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50 focus-visible:outline-primary",
          check.count > 0 && "text-destructive dark:text-red-400")}>
          <span className="min-w-0 flex-1">{t(check.label)}
            {check.action && <span className="block text-xs text-muted-foreground">{t(check.action)}</span>}
            {check.detail && <span className="block break-words text-xs text-muted-foreground">{check.detail}</span>}
          </span>
          <span className={cn("text-xs", !check.count && "text-muted-foreground")}>{t(check.status)}</span>
          <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
        </Link>
      ))}
    </div>
  </section>;
}
