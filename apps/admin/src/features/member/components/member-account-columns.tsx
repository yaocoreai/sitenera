import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { MemberAccountRow, MemberAccountStatus } from "@admin/api/modules/member";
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
import { memberStatusLabel } from "../lib/member";
import { t } from "@admin/common/i18n";

type Options = {
  actionsDisabled?: boolean;
  onOpenSessions: (row: MemberAccountRow) => void;
  onStatus: (row: MemberAccountRow, status: MemberAccountStatus) => void;
};

export function createMemberAccountColumns({ actionsDisabled = false, onOpenSessions, onStatus }: Options): AppTableColumnDef<MemberAccountRow>[] {
  return [
    {
      accessorKey: "account",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Account")} />,
      meta: { label: "Account" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.account}</span>,
    },
    {
      accessorKey: "name",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Name")} />,
      meta: { label: "Name" },
      cell: ({ row }) => <span className="break-words">{row.original.name}</span>,
    },
    {
      accessorKey: "email",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Email")} />,
      meta: { label: "Email" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.email || "—"}</span>,
    },
    {
      accessorKey: "status",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Status")} />,
      meta: { label: "Status" },
      cell: ({ row }) => <Badge variant={row.original.status === "active" ? "outline" : "secondary"}>{t(memberStatusLabel(row.original.status))}</Badge>,
    },
    {
      accessorKey: "lastLoginAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Last sign-in")} />,
      meta: { label: "Last sign-in" },
      cell: ({ row }) => formatWhen(row.original.lastLoginAt),
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Created")} />,
      meta: { label: "Created" },
      cell: ({ row }) => formatWhen(row.original.createdAt),
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 72,
      meta: { pin: "right", label: "Actions" },
      cell: ({ row }) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="h-8 w-8 p-0" disabled={actionsDisabled}>
              <span className="sr-only">{t("Open member actions")}</span>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onOpenSessions(row.original)}>{t("Sessions")}</DropdownMenuItem>
            <DropdownMenuItem disabled={row.original.status === "active"} onClick={() => onStatus(row.original, "active")}>{t("Set active")}</DropdownMenuItem>
            <DropdownMenuItem disabled={row.original.status === "inactive"} onClick={() => onStatus(row.original, "inactive")}>{t("Set inactive")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];
}

function formatWhen(value: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return format(parsed, "yyyy-MM-dd HH:mm:ss");
}
