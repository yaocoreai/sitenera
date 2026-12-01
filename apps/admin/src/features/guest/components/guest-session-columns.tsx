import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { GuestSessionRow } from "@admin/api/modules/guest";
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
import { guestSessionStateLabel } from "../lib/guest";
import { t } from "@admin/common/i18n";

type Options = {
  actionsDisabled?: boolean;
  onRevoke: (row: GuestSessionRow) => void;
};

export function createGuestSessionColumns({ actionsDisabled = false, onRevoke }: Options): AppTableColumnDef<GuestSessionRow>[] {
  return [
    {
      id: "account",
      accessorFn: (row) => row.accountName || row.accountEmail || row.accountId,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Account")} />,
      meta: { label: "Account" },
      cell: ({ row }) => (
        <span className="line-clamp-2 break-all font-mono text-xs">
          {row.original.accountName || row.original.accountEmail || row.original.accountId}
        </span>
      ),
    },
    {
      accessorKey: "state",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("State")} />,
      meta: { label: "State" },
      cell: ({ row }) => <Badge variant={row.original.state === "active" ? "outline" : "secondary"}>{t(guestSessionStateLabel(row.original.state))}</Badge>,
    },
    {
      accessorKey: "clientType",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Client")} />,
      meta: { label: "Client" },
    },
    {
      accessorKey: "deviceName",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Device")} />,
      meta: { label: "Device" },
      cell: ({ row }) => <span className="break-words">{row.original.deviceName || "—"}</span>,
    },
    {
      accessorKey: "ipAddress",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("IP")} />,
      meta: { label: "IP" },
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.ipAddress || "—"}</span>,
    },
    {
      accessorKey: "userAgent",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("User agent")} />,
      meta: { label: "User agent" },
      cell: ({ row }) => <span className="line-clamp-2 break-all text-xs text-muted-foreground">{row.original.userAgent || "—"}</span>,
    },
    {
      accessorKey: "lastSeenAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Last seen")} />,
      meta: { label: "Last seen" },
      cell: ({ row }) => formatWhen(row.original.lastSeenAt),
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
              <span className="sr-only">{t("Open session actions")}</span>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
            <DropdownMenuItem variant="destructive" disabled={row.original.state !== "active"} onClick={() => onRevoke(row.original)}>
              {t("Revoke")}</DropdownMenuItem>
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
