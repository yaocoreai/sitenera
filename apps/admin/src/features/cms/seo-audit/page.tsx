import { useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { seoAuditApi, type AuditItem } from "@admin/api/modules/seo-audit";
import { t as t, msg } from "@admin/common/i18n";
import { useAppDataBatch } from "@admin/common/data";
import { cn } from "@admin/common/utils/style";
import { Button } from "@admin/common/ui/button";
import { AuditReport } from "./audit-report";
import { AuditRuleSheet, auditDetailPageSize } from "./audit-rule-sheet";
import { auditKey, auditOverviewOptions, siteAuditReportInput, useAuditOverviewWithFeedback } from "./summary";

const auditButtonLabels = {
  complete: msg("Run site audit again"),
  failed: msg("Retry site audit"),
  cancelled: msg("Run site audit again"),
};

export default function SeoAuditPanel() {
  const client = useQueryClient();
  const overview = useAuditOverviewWithFeedback();
  const run = overview.data?.current;
  const [rule, setRule] = useState<string>();
  const refresh = () => client.invalidateQueries({ queryKey: auditKey });
  const onActionError = (error: Error) => toast.error(t(error.message));
  const start = useMutation({ mutationFn: seoAuditApi.start, onSuccess: refresh, onError: onActionError });
  const cancel = useMutation({ mutationFn: seoAuditApi.cancel, onSuccess: refresh, onError: onActionError });
  const rechecking = Boolean(run?.rechecking);
  const zeroStatus = run?.state === "running" ? msg("Pending") : run?.state === "complete" ? msg("Healthy") : msg("Not audited");
  const selected = overview.data?.checks.find(check => check.rule === rule);
  return <>
    <AuditReport
      {...siteAuditReportInput(overview)}
      zeroStatus={zeroStatus}
      onSelect={setRule}
      action={
        overview.isError ? (
          <Button variant="outline" disabled={overview.isFetching} onClick={() => void overview.refetch()}>
            {t("Refresh results")}
          </Button>
        ) : run?.state === "running" ? (
          <Button variant="outline" disabled={cancel.isPending}
            onClick={() => cancel.mutate(run.id)}>{t("Cancel audit")}</Button>
        ) : (
          <Button disabled={!overview.data || start.isPending || cancel.isPending || rechecking}
            onClick={() => start.mutate()}>
            {t(start.isPending ? msg("Audit in progress") : run ? auditButtonLabels[run.state] : msg("Start site audit"))}
          </Button>
        )
      }
    />
    {selected && <RuleSheet key={(run?.id ?? "") + selected.rule} rule={selected.rule} count={selected.count} run={run} rechecking={rechecking} close={() => setRule(undefined)} />}
  </>;
}

type Current = Awaited<ReturnType<typeof seoAuditApi.overview>>["current"];
function RuleSheet({ rule, count, run, rechecking, close }: {rule: string; count: number; run?: Current; rechecking: boolean; close: () => void}) {
  const client = useQueryClient();
  const [requestedPage, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(count / auditDetailPageSize));
  const page = Math.min(requestedPage, pages);
  const report = useQuery({ queryKey: [...auditKey, "details", run?.id, rule, page, count, run?.state, run?.rechecking],
    queryFn: async () => {
      const result = await seoAuditApi.details(page, rule);
      if (result.run?.id !== run?.id || (result.run?.matched !== undefined && result.run.matched !== count)) {
        await client.fetchQuery({ ...auditOverviewOptions, staleTime: 0 });
      }
      return result;
    },
    refetchInterval: run?.state === "running" || run?.rechecking ? 3000 : false });
  const detailRun = report.data?.run;
  const matchesOverview = detailRun?.id === run?.id
    && (detailRun?.matched === undefined || detailRun.matched === count);
  const batch = useAppDataBatch();
  const [checking, setChecking] = useState<string>();
  const selectedUrls = Object.keys(batch.rowSelection).filter(url => batch.rowSelection[url]);
  async function recheckUrls(urls: string[]) {
    await batch.run({
      items: urls,
      execute: async url => {
        setChecking(url);
        await seoAuditApi.recheckUrl(url);
        return url;
      },
      onSettled: async (succeeded, failure) => {
        setChecking(undefined);
        batch.dropIds(succeeded);
        if (failure) toast.error(failure.error instanceof Error ? t(failure.error.message) : t("Request failed"));
        await client.invalidateQueries({ queryKey: auditKey });
      },
    });
  }

  return (
    <AuditRuleSheet<AuditItem>
      rule={rule}
      count={count}
      close={close}
      rows={matchesOverview ? report.data?.items ?? [] : []}
      getRowId={row => row.url}
      renderAction={run ? (row) => (
        <Button type="button" size="icon-sm" variant="outline" disabled={batch.pending || rechecking}
          title={t("Recheck")} aria-label={t("Recheck")} onClick={() => void recheckUrls([row.url])}>
          <RefreshCw aria-hidden className={cn("size-4", checking === row.url && "motion-safe:animate-spin")} />
        </Button>
      ) : undefined}
      toolbar={{
        selection: batch.selection(selectedUrls.length, [{
          key: "recheck-selected",
          label: t("Recheck selected"),
          disabled: rechecking,
          onClick: () => recheckUrls(selectedUrls),
        }]),
      }}
      tableState={{
        enableRowSelection: Boolean(run && count),
        ...batch.tableSelection,
        isLoading: report.isLoading || (!matchesOverview && report.isFetching),
        isError: report.isError,
        emptyMessage: t(!matchesOverview ? msg("Could not refresh report") : run?.state === "running" ? msg("Pending") : run?.state === "complete" ? msg("No findings") : msg("Not audited")),
      }}
      pagination={count > 0 ? {
        total: count, selectedCount: selectedUrls.length, page, totalPages: pages,
        pageSize: auditDetailPageSize, pageSizeOptions: [auditDetailPageSize], onPageChange: setPage,
      } : undefined}
    />
  );
}
