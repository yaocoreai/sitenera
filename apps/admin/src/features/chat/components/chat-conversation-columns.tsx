import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { ChatConversationRow, ChatMark } from "@admin/api/modules/chat";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { ChatMarkBadge, chatMarkMenuItems } from "./chat-mark";
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

type Options = {
  onOpen: (row: ChatConversationRow) => void;
  onMark: (row: ChatConversationRow, mark: ChatMark) => void;
  actionsDisabled?: boolean;
};

export function createChatConversationColumns({ onOpen, onMark, actionsDisabled = false }: Options): AppTableColumnDef<ChatConversationRow>[] {
  return [
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated")} />,
      meta: { label: "Updated" },
      cell: ({ row }) => format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm:ss"),
    },
    {
      accessorKey: "path",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Page")} />,
      meta: { label: "Page" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.path}</span>,
    },
    {
      accessorKey: "locale",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Locale")} />,
      meta: { label: "Locale" },
    },
    {
      accessorKey: "mark",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Mark")} />,
      meta: { label: "Mark" },
      cell: ({ row }) => <ChatMarkBadge mark={row.original.mark} />,
    },
    {
      id: "counts",
      accessorFn: (row) => row.messageCount ?? 0,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Messages / Questions")} />,
      meta: { label: "Messages / Questions" },
      cell: ({ row }) => (
        <span className="tabular-nums">{formatCompactCount(row.original.messageCount ?? 0)} / {formatCompactCount(row.original.questionCount ?? 0)}</span>
      ),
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
              <span className="sr-only">{t("Open conversation actions")}</span>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onOpen(row.original)}>{t("Open")}</DropdownMenuItem>
            <DropdownMenuSeparator />
            {chatMarkMenuItems(row.original.mark, (mark) => onMark(row.original, mark))}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];
}
