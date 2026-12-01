import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import type { SurveyDefinition } from "../lib/survey";
import { surveyKindFact } from "../types/survey-kind.ts";
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

type Options = {
  pendingId?: string | null;
  actionsDisabled?: boolean;
  onEdit: (row: SurveyDefinition) => void;
  onSubmissions: (row: SurveyDefinition) => void;
  onPublish: (row: SurveyDefinition) => void;
  onUnpublish: (row: SurveyDefinition) => void;
  onDelete: (row: SurveyDefinition) => void;
};

export function createSurveyColumns({
  pendingId,
  actionsDisabled = false,
  onEdit,
  onSubmissions,
  onPublish,
  onUnpublish,
  onDelete,
}: Options): AppTableColumnDef<SurveyDefinition>[] {
  return [
    {
      id: "survey",
      accessorFn: (row) => row.remark,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Remark")} />
      ),
      meta: { label: "Remark" },
      cell: ({ row }) => (
        <div className="min-w-40">
          <div className="font-medium">{row.original.remark}</div>
          <div className="text-xs text-muted-foreground">{row.original.key}</div>
        </div>
      ),
    },
    {
      id: "kind",
      accessorFn: (row) => row.kind,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Type")} />
      ),
      cell: ({ row }) => t(surveyKindFact(row.original.kind).label),
    },
    {
      id: "status",
      accessorFn: (row) => row.status,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Status")} />
      ),
      cell: ({ row }) => (
        <Badge variant={row.original.status === "published" ? "default" : "secondary"}>
          {t(
            row.original.status === "published"
              ? "Published"
              : row.original.status === "draft"
                ? "Draft"
                : row.original.status === "closed"
                  ? "Closed"
                  : row.original.status,
          )}
        </Badge>
      ),
    },
    {
      id: "fields",
      accessorFn: (row) => row.definition.fields.length,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Fields")} />
      ),
    },
    {
      id: "submissions",
      accessorFn: (row) => typeof row.submissions === "number" ? row.submissions : -1,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Submission count")} />
      ),
      meta: { label: "Submission count" },
      cell: ({ row }) => {
        const count = row.original.submissions;
        if (typeof count !== "number" || !Number.isFinite(count)) return <span className="text-muted-foreground">—</span>;
        return formatCompactCount(count);
      },
    },
    {
      id: "updatedAt",
      accessorFn: (row) => row.updatedAt,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Updated")} />
      ),
      cell: ({ row }) => format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm"),
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 72,
      meta: { pin: "right", label: "Actions" },
      cell: ({ row }) => {
        const busy = actionsDisabled || pendingId === row.original.id;
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" disabled={busy}>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => onEdit(row.original)}>
                {t("Edit")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onSubmissions(row.original)}>
                {t("Submissions")}</DropdownMenuItem>
              {row.original.status === "published" ? (
                <DropdownMenuItem onClick={() => onUnpublish(row.original)}>
                  {t("Unpublish")}</DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => onPublish(row.original)}>
                  {t("Publish")}</DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onClick={() => onDelete(row.original)}>
                {t("Delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];
}
