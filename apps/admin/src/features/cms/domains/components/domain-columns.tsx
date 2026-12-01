import { canonicalPolicyPublishes } from "../../contract/canonical-policy.ts";
import { toast } from "sonner";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import type { FormFieldOption } from "@admin/common/form/types";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { domainLocaleLabel, type DomainRow } from "../lib/domain";
import { publicSiteUrl } from "../../site/lib/public-url";
import { t } from "@admin/common/i18n";

type DomainColumnsOptions = {
  canUpdate: boolean;
  canDeleteDomain: (domain: DomainRow) => boolean;
  pendingDomainId?: string | null;
  selectionLocked?: boolean;
  localeOptions: readonly FormFieldOption[];
  onEdit: (domain: DomainRow) => void;
  onDelete: (domain: DomainRow) => void;
  onIndexNow: (domain: DomainRow) => void;
};

export function createDomainColumns({
  canUpdate,
  canDeleteDomain,
  pendingDomainId,
  selectionLocked = false,
  localeOptions,
  onEdit,
  onDelete,
  onIndexNow,
}: DomainColumnsOptions): AppTableColumnDef<DomainRow>[] {
  return [
    {
      accessorKey: "host",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Host")} />
      ),
      meta: { label: "Host" },
      cell: ({ row }) => (
        <a
          className="break-all font-medium text-primary underline-offset-4 hover:underline"
          href={publicSiteUrl(row.original.host).href}
          target="_blank"
          rel="noreferrer"
        >
          {row.original.host}
        </a>
      ),
    },
    {
      accessorKey: "defaultLocale",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Public locale")} />
      ),
      meta: { label: "Public locale" },
      size: 160,
      cell: ({ row }) =>
        t(domainLocaleLabel(row.original.defaultLocale, localeOptions)),
    },
    {
      accessorKey: "canonicalPolicy",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Canonical policy")} />
      ),
      meta: { label: "Canonical policy" },
      size: 160,
      cell: ({ row }) => (
        <Badge
          variant={
            canonicalPolicyPublishes(row.original.canonicalPolicy)
              ? "default"
              : "secondary"
          }
        >
          {canonicalPolicyPublishes(row.original.canonicalPolicy)
            ? (row.original.recoveryEnabled ? t("Independent with recovery") : t("Independent"))
            : t("Alias")}
        </Badge>
      ),
    },
    {
      id: "redirect",
      accessorFn: (domain) => domain.redirectTo ?? "",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Redirect")} />
      ),
      meta: { label: "Redirect" },
      cell: ({ row }) =>
        row.original.redirectTo ? (
          <div className="w-full max-w-[280px] min-w-0 break-all whitespace-normal text-sm">
            {row.original.redirectTo}
            <div className="text-xs text-muted-foreground">
              {row.original.recoveryEnabled ? t("301 recovery") : row.original.redirectStatusCode === 301
                ? t("301 Permanent")
                : t("302 Temporary")}
            </div>
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Updated at")} />
      ),
      meta: { label: "Updated at" },
      size: 160,
      cell: ({ row }) =>
        format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm:ss"),
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 72,
      meta: { pin: "right", label: "Actions" },
      cell: ({ row }) => {
        const domain = row.original;
        const canDelete = canDeleteDomain(domain);
        if (
          (!canUpdate && !canDelete && !domain.recoveryEnabled) ||
          selectionLocked ||
          pendingDomainId === domain.id
        )
          return null;

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <span className="sr-only">{t("Open domain actions")}</span>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              {domain.recoveryEnabled && (
                <DropdownMenuItem onClick={() => {
                  void copyTextToClipboard(`https://${domain.host}/?restore=1`)
                    .then(() => toast.success(t("Copied to clipboard")))
                    .catch((error: Error) => toast.error(t(error.message)));
                }}>
                  {t("Copy recovery link")}
                </DropdownMenuItem>
              )}
              {canUpdate && canonicalPolicyPublishes(domain.canonicalPolicy) ? (
                <DropdownMenuItem onClick={() => onIndexNow(domain)}>
                  {t("Submit to IndexNow")}</DropdownMenuItem>
              ) : null}
              {canUpdate ? (
                <DropdownMenuItem onClick={() => onEdit(domain)}>
                  {t("Edit")}</DropdownMenuItem>
              ) : null}
              {canDelete ? (
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onClick={() => onDelete(domain)}
                >
                  {t("Delete")}</DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];
}
