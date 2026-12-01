import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { t as t, msg } from "@admin/common/i18n";
import { cn } from "@admin/common/utils/style";
import { formatCompactCount } from "@admin/common/utils/format";
import { HealthScoreRing } from "../components/health-score-ring";
import { useReportAgent } from "@admin/common/report";
import { auditReportData, type AuditCheck, type AuditReportSource } from "./report-agent";

export function AuditReport({ agent, score, progress, scanned, checks, action, onSelect, notice, zeroStatus = msg("Healthy") }: {
  agent: AuditReportSource;
  score: number | null;
  progress: number;
  scanned: number;
  checks: readonly AuditCheck[];
  action: ReactNode;
  onSelect: (rule: string) => void;
  notice?: ReactNode;
  zeroStatus?: string;
}) {
  const report = auditReportData(agent, { score, progress, scanned, checks });
  useReportAgent(report);
  const totalIssues = report.summary.issues ?? 0;
  const orderedChecks = checks.toSorted((a, b) => b.count - a.count);
  return (
    <div className="mx-auto w-full max-w-xl space-y-6">
      <HealthScoreRing
        label={t("Page health score")}
        score={score}
        progress={progress}
        progressLabel={t("Scan progress")}
        caption={t("{scanned} pages scanned", { scanned: formatCompactCount(scanned) })}
      />
      {notice}
      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <h2 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold">
            {t("Audit checks")}
            {totalIssues > 0 && <span className="text-sm font-medium tabular-nums text-destructive dark:text-red-400">
              {t("Issues: {count}", { count: formatCompactCount(totalIssues) })}
            </span>}
          </h2>
          {action}
        </div>
        {orderedChecks.length > 0 && <div className="divide-y rounded-lg border">
          {orderedChecks.map(({ rule, count, review, zeroStatus: checkStatus }) => (
            <button key={rule} type="button" onClick={() => onSelect(rule)}
              className={cn("flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-muted/50 focus-visible:outline-primary",
                count > 0 && !review && "text-destructive dark:text-red-400")}>
              <span className="min-w-0 flex-1">{t(rule)}</span>
              <span className={cn("text-xs", count === 0 && "text-muted-foreground")}>{t(count ? review ? (rule === "Review Product snippet exemption" ? msg("Exempt") : msg("Review recommended")) : msg("Issues found") : checkStatus ?? zeroStatus)}</span>
              {count > 0 && <span className="font-medium tabular-nums">{formatCompactCount(count)}</span>}
              <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
            </button>
          ))}
        </div>}
      </section>
    </div>
  );
}
