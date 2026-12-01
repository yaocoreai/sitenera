import { t } from "@admin/common/i18n";
import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { GuestAccountRow } from "@admin/api/modules/guest";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";

type Options = {
  actionsDisabled?: boolean;
  onOpenSessions: (row: GuestAccountRow) => void;
  onRevoke: (row: GuestAccountRow) => void;
};

export function createGuestAccountColumns({ actionsDisabled = false, onOpenSessions, onRevoke }: Options): AppTableColumnDef<GuestAccountRow>[] {
  return [
    {
      accessorKey: "email",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Email")} />,
      meta: { label: "Email" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.email || "—"}</span>,
    },
    {
      accessorKey: "name",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Name")} />,
      meta: { label: "Name" },
      cell: ({ row }) => <span className="break-words">{row.original.name || "—"}</span>,
    },
    {
      accessorKey: "id",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Account")} />,
      meta: { label: "Account" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.id}</span>,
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
              <span className="sr-only">{t("Open guest actions")}</span>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onOpenSessions(row.original)}>{t("Sessions")}</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => onRevoke(row.original)}>{t("Revoke sessions")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];
}

function formatWhen(value: string) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return format(parsed, "yyyy-MM-dd HH:mm:ss");
}
