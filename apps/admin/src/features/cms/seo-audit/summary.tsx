import { useQuery } from "@tanstack/react-query";
import { seoAuditApi } from "@admin/api/modules/seo-audit";

import { useAuditErrorToast } from "./use-audit-error-toast";
import { msg } from "@admin/common/i18n";
import { reportQueryStatus } from "@admin/common/report/model";
import type { AuditReportSource } from "./report-agent";

export const auditKey = ["cms", "seo-audit"];
export const auditOverviewOptions = { queryKey: [...auditKey, "overview"], queryFn: seoAuditApi.overview };
export function useAuditOverview() {
  return useQuery({ ...auditOverviewOptions, refetchOnWindowFocus: true,
    refetchInterval: query => query.state.data?.current?.state === "running" || query.state.data?.current?.rechecking ? 3000 : false });
}
export function useAuditOverviewWithFeedback() {
  const overview = useAuditOverview();
  const run = overview.data?.current;
  useAuditErrorToast("seo-audit-overview", overview.error?.message);
  useAuditErrorToast("seo-audit-run-" + run?.id, run?.failure);
  useAuditErrorToast("seo-audit-recheck-" + run?.id, run?.recheckFailed ? msg("Recheck failed") : null);
  return overview;
}

const runStates = {
  running: msg("Audit in progress"),
  failed: msg("Audit failed"),
  cancelled: msg("Audit cancelled"),
  complete: msg("Audit completed"),
};

export function auditStatusLabel(query: Pick<ReturnType<typeof useAuditOverview>, "data" | "isError">) {
  if (query.isError) return query.data ? msg("Could not refresh report") : msg("Report unavailable");
  if (!query.data) return "Loading report...";
  return query.data.current ? runStates[query.data.current.state] : msg("Not audited");
}

export function siteAuditReportInput(query: Pick<ReturnType<typeof useAuditOverview>, "data" | "isError" | "isFetching" | "isRefetchError">) {
  const run = query.data?.current;
  const status = reportQueryStatus(query);
  const agent: AuditReportSource = {
    id: "site-seo-audit", title: "Site SEO audit", source: query.data,
    scope: { filters: run ? { runId: run.id, state: run.state } : { state: "not-audited" } },
    status: status === "ready" && !run ? "empty" : status,
    refreshing: query.isFetching || run?.rechecking || run?.state === "running",
    notes: [
      "The overview reads the latest Service audit run for the configured site and its eligible domains.",
      "Score and progress use eligible public page URLs. Rule counts include observations collected so far and may cover sitemap checks as well.",
    ],
    measured: Boolean(run), complete: run?.state === "complete" && !run.rechecking && !run.recheckFailed, total: run?.pages ?? null,
  };
  return {
    agent,
    score: run?.score ?? null,
    progress: run?.pages ? run.scanned * 100 / run.pages : 0,
    scanned: run?.scanned ?? 0,
    checks: query.data?.checks ?? [],
  };
}
