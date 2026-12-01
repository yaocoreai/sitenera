import { categoryCountDataset } from "@admin/common/report/category";
import type { ReportData, ReportMetric } from "@admin/common/report/types";

export type AuditCheck = {
  rule: string;
  count: number;
  review?: boolean;
  zeroStatus?: string;
  siteOnly?: boolean;
};

export type AuditReportSource = Pick<ReportData, "id" | "source" | "title" | "scope" | "status" | "refreshing" | "notes"> & {
  measured: boolean;
  complete: boolean;
  scoped?: boolean;
  total: number | null;
};

const metrics: readonly ReportMetric[] = [
  { id: "healthScore", label: "Page health score", unit: { kind: "ratio" } },
  { id: "progress", label: "Scan progress", unit: { kind: "ratio" } },
  { id: "scannedPages", label: "Scanned pages", unit: { kind: "count" } },
  { id: "plannedPages", label: "Planned pages", unit: { kind: "count" } },
  { id: "issues", label: "Issues", unit: { kind: "count" }, description: "Sum of issue counts across rules. An inspected target can count under several rules." },
  { id: "reviewFindings", label: "Review findings", unit: { kind: "count" }, description: "Sum of review-only counts, including exemptions where the rule reports them." },
];

export function auditReportData(source: AuditReportSource, { score, progress, scanned, checks }: {
  score: number | null;
  progress: number;
  scanned: number;
  checks: readonly AuditCheck[];
}): ReportData {
  const { measured, complete, scoped, total, ...report } = source;
  const rows = (review: boolean) => checks.filter((check) => Boolean(check.review) === review).map(({ rule, count, siteOnly }) => ({
    key: rule,
    count: (scoped && siteOnly) || (count === 0 && !complete) ? null : count,
  }));
  const totalFor = (review: boolean) => {
    if (!measured) return null;
    const count = checks.reduce((sum, check) =>
      sum + ((!scoped || !check.siteOnly) && Boolean(check.review) === review ? check.count : 0), 0);
    return count || (complete ? 0 : null);
  };
  return {
    ...report,
    metrics,
    summary: {
      healthScore: score === null ? null : score / 100,
      progress: total ? progress / 100 : null,
      scannedPages: measured ? scanned : null,
      plannedPages: total,
      issues: totalFor(false),
      reviewFindings: totalFor(true),
    },
    datasets: measured ? [
      categoryCountDataset("issues-by-rule", "Audit issues", "issues", rows(false), "Observed issue counts by rule. A null value means a zero cannot be verified or the rule does not apply to this scope."),
      categoryCountDataset("reviews-by-rule", "Audit review findings", "reviewFindings", rows(true), "Observed review-only counts by rule. A null value means a zero cannot be verified or the rule does not apply to this scope."),
    ] : [],
  };
}
