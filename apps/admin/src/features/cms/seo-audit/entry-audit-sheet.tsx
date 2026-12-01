import { useMemo, useRef, useState, type ComponentProps } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { t as t, msg } from "@admin/common/i18n";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { languageDisplayLabel } from "@admin/common/utils/languages";
import { cn } from "@admin/common/utils/style";
import { AuditReport } from "./audit-report";
import type { AuditCheck } from "./report-agent";
import { AuditRuleSheet, auditDetailPageSize } from "./audit-rule-sheet";
import { auditOverviewOptions } from "./summary";
import { auditErrorMessage, entryAuditKey, entryAuditQuery, inspectVersion, rowFindings, type AuditScope, type ScopedAuditRow } from "./entry-audit";

function rowKey(row: ScopedAuditRow) {
  return JSON.stringify([row.page.id, row.version?.url]);
}

function isReview(rule: string, catalog: ReadonlyMap<string, boolean | undefined>) {
  return catalog.get(rule) ?? (rule.startsWith("Review ") && rule !== "Review Product snippet eligibility");
}

export function SeoAuditButton({ size = "xs", className, ...scope }: AuditScope & Pick<
  ComponentProps<typeof Button>, "size" | "className"
>) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = t(scope.moduleId !== undefined ? msg("Check module SEO") : msg("Check page SEO"));

  return (
    <>
      <Button ref={trigger} type="button" variant="outline" size={size} className={className} onClick={() => setOpen(true)}>
        {title}
      </Button>
      {open && (
        <PageSheet
          open
          onOpenChange={setOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
          size="browser"
          title={title}
          description={<span>{scope.label} · {t("Checks the saved public pages.")}</span>}
          bodyClassName="px-4 pb-6"
        >
          <ScopedAuditReport scope={scope} />
        </PageSheet>
      )}
    </>
  );
}

function ScopedAuditReport({ scope }: { scope: AuditScope }) {
  const client = useQueryClient();
  const queryKey = entryAuditKey(scope);
  const queryFn = entryAuditQuery(scope);
  const reportQuery = useQuery({
    queryKey,
    queryFn,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const overviewQuery = useQuery(auditOverviewOptions);
  const [rule, setRule] = useState<string>();
  const ruleTrigger = useRef<HTMLElement>(null);
  const recheck = useMutation({
    mutationFn: ({ page, version }: ScopedAuditRow & { version: NonNullable<ScopedAuditRow["version"]> }) =>
      inspectVersion(page, version),
    onMutate: () => client.getQueryData<Awaited<ReturnType<typeof queryFn>>>(queryKey),
    onSuccess: (row, input, startedFrom) => {
      if (!startedFrom || client.getQueryData(queryKey) !== startedFrom) return;
      const key = rowKey(input);
      client.setQueryData(queryKey, {
        ...startedFrom,
        rows: row
          ? startedFrom.rows.map((item) => rowKey(item) === key ? row : item)
          : startedFrom.rows.filter((item) => rowKey(item) !== key),
      });
    },
  });
  const report = reportQuery.data;
  const catalog = useMemo(() => new Map(
    overviewQuery.data?.checks.map(check => [check.rule, check.review]),
  ), [overviewQuery.data]);
  const { affected, inspected, healthy, scannedPages } = useMemo(() => {
    const matches = new Map<string, ScopedAuditRow[]>();
    const scannedPages = new Set<string>();
    let inspected = 0;
    let healthy = 0;
    for (const row of report?.rows ?? []) {
      const rules = new Set(rowFindings(row).map((finding) => finding.rule));
      if (row.result) {
        scannedPages.add(row.page.id);
        inspected++;
        if ([...rules].every(key => isReview(key, catalog))) healthy++;
      }
      for (const key of rules) {
        const rows = matches.get(key);
        if (rows) rows.push(row);
        else matches.set(key, [row]);
      }
    }
    return {
      affected: matches,
      inspected,
      healthy,
      scannedPages: scannedPages.size,
    };
  }, [report, catalog]);

  const checks = new Map<string, AuditCheck>(
    (overviewQuery.data?.checks ?? []).map(({ rule, review, siteOnly }) => [
      rule, { rule, review, siteOnly, count: 0, zeroStatus: siteOnly ? msg("Site audit only") : undefined },
    ]),
  );
  for (const [rule, rows] of affected) {
    const check = checks.get(rule);
    if (check) check.count = rows.length;
    else checks.set(rule, { rule, review: isReview(rule, catalog), count: rows.length });
  }

  const checking = reportQuery.isFetching;
  const catalogError = !overviewQuery.data && overviewQuery.isError;
  const error = reportQuery.error ?? (catalogError ? overviewQuery.error : null);
  const complete = !checking && !recheck.isPending && !error && !!inspected && !report?.rows.some((row) => row.error);
  const source = useMemo(() => ({ report, catalog, complete }), [report, catalog, complete]);
  const emptyStatus = checking ? msg("Pending") : inspected ? msg("No findings") : msg("Not audited");
  const unavailable = !checking && !reportQuery.isError && !inspected && affected.size === 0;
  return (
    <>
      <AuditReport
        agent={{
          id: "scoped-seo-audit", title: "Page or module SEO audit", source,
          scope: { siteId: scope.siteId, filters: scope.moduleId === undefined ? { pageId: scope.pageId } : { moduleId: scope.moduleId } },
          status: error ? "error" : inspected || affected.size ? "ready" : checking ? "loading" : "empty",
          refreshing: checking || recheck.isPending,
          notes: [
            "Counts are from the selected page or module. A single page can have several inspected language or domain versions.",
            "The score uses successful version inspections; scannedPages counts distinct pages with an inspection result. Progress includes pages attempted.",
            "Counts include findings observed so far. Site-only checks are excluded from this scope.",
          ],
          measured: Boolean(inspected || affected.size),
          complete,
          scoped: true, total: report?.total ?? null,
        }}
        score={inspected ? Math.round(healthy * 100 / inspected) : null}
        progress={report?.total ? report.scanned * 100 / report.total : 0}
        scanned={scannedPages}
        checks={[...checks.values()]}
        zeroStatus={emptyStatus}
        notice={error ? (
          <p role="alert" className="text-sm text-destructive">{t(auditErrorMessage(error))}</p>
        ) : unavailable && (
          <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
            {t(report?.unavailable ?? msg("No pages to check"))}
          </p>
        )}
        action={
          <Button type="button" disabled={checking || recheck.isPending} onClick={() => {
            if (catalogError) void overviewQuery.refetch();
            if (reportQuery.isError || !catalogError) void reportQuery.refetch();
          }}>
            {t(checking ? msg("Audit in progress") : error ? "Retry" : msg("Run audit again"))}
          </Button>
        }
        onSelect={(rule) => {
          ruleTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setRule(rule);
        }}
      />
      {rule && (
        <ScopedRuleSheet
          key={rule}
          rule={rule}
          rows={affected.get(rule) ?? []}
          close={() => setRule(undefined)}
          restoreFocus={() => ruleTrigger.current?.focus()}
          emptyMessage={checks.get(rule)?.zeroStatus ?? emptyStatus}
          checking={checking || recheck.isPending}
          rechecking={recheck.isPending && recheck.variables ? rowKey(recheck.variables) : undefined}
          onRecheck={recheck.mutate}
        />
      )}
    </>
  );
}

function ScopedRuleSheet({ rule, rows, close, restoreFocus, emptyMessage, checking, rechecking, onRecheck }: {
  rule: string;
  rows: ScopedAuditRow[];
  close: () => void;
  restoreFocus: () => void;
  emptyMessage: string;
  checking: boolean;
  rechecking?: string;
  onRecheck: (row: ScopedAuditRow & { version: NonNullable<ScopedAuditRow["version"]> }) => void;
}) {
  const [requestedPage, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / auditDetailPageSize));
  const page = Math.min(requestedPage, totalPages);
  const details = rows.slice((page - 1) * auditDetailPageSize, page * auditDetailPageSize).map((row) => ({
    ...row,
    ...row.version,
    path: row.page.path,
    title: row.result?.title,
    meta: row.version && <>
      {languageDisplayLabel(row.version.locale)}
      {row.result?.status != null && ` · HTTP ${row.result.status}`}
    </>,
    findings: rowFindings(row),
  }));
  return (
    <AuditRuleSheet
      rule={rule}
      count={rows.length}
      close={close}
      restoreFocus={restoreFocus}
      rows={details}
      getRowId={rowKey}
      renderAction={(row) => {
        const { version } = row;
        if (!version) return null;
        return (
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={checking}
            title={t("Recheck")}
            aria-label={`${t("Recheck")} · ${version.locale} · ${version.url}`}
            onClick={() => onRecheck({ ...row, version })}
          >
            <RefreshCw aria-hidden className={cn("size-4", rechecking === rowKey(row) && "motion-safe:animate-spin")} />
          </Button>
        );
      }}
      tableState={{ emptyMessage: t(emptyMessage) }}
      pagination={totalPages > 1 ? {
        total: rows.length, page, totalPages, pageSize: auditDetailPageSize,
        pageSizeOptions: [auditDetailPageSize], onPageChange: setPage,
      } : undefined}
    />
  );
}
