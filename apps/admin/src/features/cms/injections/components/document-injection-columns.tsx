import { t } from "@admin/common/i18n";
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
import {
  consentPurposeLabels,
  snippetPlacementSummary,
  type DocumentInjection,
  type DocumentInjectionSite,
} from "../lib/injection";

type Options = {
  site: DocumentInjectionSite;
  pendingId?: string | null;
  selectionLocked?: boolean;
  onEdit: (row: DocumentInjection) => void;
  onToggle: (row: DocumentInjection) => void;
  onDelete: (row: DocumentInjection) => void;
};
export function createDocumentInjectionColumns({
  site,
  pendingId,
  selectionLocked = false,
  onEdit,
  onToggle,
  onDelete,
}: Options): AppTableColumnDef<DocumentInjection>[] {
  const domains = new Map(
    site.domains.map((domain) => [domain.id, domain.host]),
  );
  return ([
    {
      id: "injection",
      accessorFn: (row) => row.remark ?? "",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Injection")} />
      ),
      meta: { label: "Injection" },
      cell: ({ row }) => (
        <div className="font-medium">
          {row.original.remark || t("Untitled injection")}
        </div>
      ),
    },
    {
      id: "scope",
      accessorFn: (row) =>
        row.domainId
          ? (domains.get(row.domainId) ?? row.domainId)
          : "All site domains",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Domain scope")} />
      ),
      meta: { label: "Domain scope" },
      cell: ({ row }) =>
        row.original.domainId ? (
          (domains.get(row.original.domainId) ?? row.original.domainId)
        ) : (
          <span className="text-muted-foreground">{t("All site domains")}</span>
        ),
    },
    {
      id: "placements",
      accessorFn: (row) => snippetPlacementSummary(row),
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Placements")} />
      ),
      meta: { label: "Placements" },
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {[...new Set((row.original.snippets ?? []).map((snippet) => snippet.placement))].map(
            (placement) => (
              <Badge key={placement} variant="outline">
                {t(placement)}
              </Badge>
            ),
          )}
        </div>
      ),
    },
    {
      id: "subscriptions",
      accessorFn: (row) => row.subscriptions?.length ?? 0,
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Subscriptions")} />
      ),
      meta: { label: "Subscriptions" },
      cell: ({ row }) => {
        const count = row.original.subscriptions?.length ?? 0;
        return count ? (
          <Badge variant="outline">{count}</Badge>
        ) : (
          <span className="text-muted-foreground">0</span>
        );
      },
    },
    {
      id: "consent",
      accessorFn: (row) => (row.requiredConsent ?? []).join(", "),
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Required consent")} />
      ),
      meta: { label: "Required consent" },
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {(row.original.requiredConsent ?? []).length ? (
            row.original.requiredConsent.map((purpose) => (
              <Badge key={purpose} variant="secondary">
                {t(consentPurposeLabels[purpose])}
              </Badge>
            ))
          ) : (
            <span className="text-muted-foreground">{t("None")}</span>
          )}
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Status")} />
      ),
      meta: { label: "Status" },
      cell: ({ row }) => (
        <Badge
          variant={row.original.status === "active" ? "default" : "secondary"}
        >
          {row.original.status === "active" ? t("Active") : t("Disabled")}
        </Badge>
      ),
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Updated at")} />
      ),
      meta: { label: "Updated at" },
      cell: ({ row }) =>
        row.original.updatedAt
          ? format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm:ss")
          : "—",
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 72,
      meta: { pin: "right", label: "Actions" },
      cell: ({ row }) =>
        selectionLocked || pendingId === row.original.id ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm">
                <MoreHorizontal className="size-4" />
                <span className="sr-only">{t("Open injection actions")}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => onEdit(row.original)}>
                {t("Edit")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onToggle(row.original)}>
                {row.original.status === "active" ? t("Disable") : t("Enable")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => onDelete(row.original)}
              >
                {t("Delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ),
    },
  ] satisfies AppTableColumnDef<DocumentInjection>[]).map((column) => ({
    ...column,
    enableSorting: false,
  }));
}
