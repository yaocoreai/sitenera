import type { ReactNode } from "react";

import type { AuditItem } from "@admin/api/modules/seo-audit";
import { AppDataView } from "@admin/common/data";
import type { AppDataPaginationProps, AppDataToolbarProps } from "@admin/common/data/types";
import { t as t } from "@admin/common/i18n";
import { PageSheet } from "@admin/common/shell/page-sheet";
import type { AppTableColumnDef, AppTableProps } from "@admin/common/table";
import { formatCompactCount } from "@admin/common/utils/format";

type AuditDetail = {
  title?: string | null;
  url?: string;
  openUrl?: string;
  path?: string;
  meta?: ReactNode;
  findings: AuditItem["findings"];
};

export const auditDetailPageSize = 40;

export function AuditRuleSheet<Row extends AuditDetail>({
  rule,
  count,
  close,
  restoreFocus,
  rows,
  getRowId,
  renderAction,
  toolbar,
  tableState,
  pagination,
}: {
  rule: string;
  count: number;
  close: () => void;
  restoreFocus?: () => void;
  rows: Row[];
  getRowId: (row: Row) => string;
  renderAction?: (row: Row) => ReactNode;
  toolbar?: AppDataToolbarProps;
  tableState?: Omit<AppTableProps<Row>, "columns" | "data" | "getRowId" | "pinColumnsOnNarrow">;
  pagination?: AppDataPaginationProps;
}) {
  const columns: AppTableColumnDef<Row>[] = [
    {
      accessorKey: "url",
      header: t("URL"),
      size: 340,
      cell: ({ row: { original } }) => {
        const url = original.openUrl ?? original.url;
        return (
          <div className="space-y-1 whitespace-normal break-words">
            {original.title && <div className="font-medium">{original.title}</div>}
            {url ? <a className="break-all underline" href={url} target="_blank" rel="noreferrer">{url}</a> : original.path}
            {original.meta && <div className="text-xs text-muted-foreground">{original.meta}</div>}
          </div>
        );
      },
    },
    {
      id: "findings",
      header: t("Findings"),
      size: 320,
      cell: ({ row }) => {
        const evidence = row.original.findings.filter((finding) => finding.rule === rule && finding.evidence);
        return evidence.length ? <div className="space-y-1 whitespace-pre-line break-all">
          {evidence.map((finding, index) => <p key={index}>{finding.evidence}</p>)}
        </div> : "—";
      },
    },
  ];
  if (renderAction) {
    columns.push({
      id: "actions",
      header: t("Actions"),
      size: 80,
      meta: { pin: "right" },
      cell: ({ row }) => renderAction(row.original),
    });
  }

  return (
    <PageSheet
      open
      onOpenChange={(open) => { if (!open) close(); }}
      onCloseAutoFocus={restoreFocus ? (event) => { event.preventDefault(); restoreFocus(); } : undefined}
      size="browser"
      title={t(rule)}
      description={t("Affected URLs: {count}", { count: formatCompactCount(count) })}
      bodyClassName="px-4 pb-6"
    >
      <AppDataView
        toolbar={toolbar}
        table={{ ...tableState, columns, data: rows, getRowId, pinColumnsOnNarrow: true }}
        pagination={pagination}
      />
    </PageSheet>
  );
}
