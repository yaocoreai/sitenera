import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { ChatMark, ChatSubmissionRow } from "@admin/api/modules/chat";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { ChatMarkBadge, chatMarkMenuItems } from "./chat-mark";
import { chatSubmissionChoices } from "../lib/chat";
import { t } from "@admin/common/i18n";

type Options = {
  keywordsById: ReadonlyMap<string, string>;
  onView: (row: ChatSubmissionRow) => void;
  onMark: (row: ChatSubmissionRow, mark: ChatMark) => void;
  actionsDisabled?: boolean;
};

export function createChatSubmissionColumns({ keywordsById, onView, onMark, actionsDisabled = false }: Options): AppTableColumnDef<ChatSubmissionRow>[] {
  return [
    {
      id: "message",
      accessorFn: (row) => keywordsById.get(row.messageId)?.trim() || "Message",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Message")} />,
      meta: { label: "Message" },
      cell: ({ row }) => (
        <span className="line-clamp-2 break-words">{keywordsById.get(row.original.messageId)?.trim() || t("Message")}</span>
      ),
    },
    {
      accessorKey: "kind",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Kind")} />,
      meta: { label: "Kind" },
    },
    {
      accessorKey: "mark",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Mark")} />,
      meta: { label: "Mark" },
      cell: ({ row }) => <ChatMarkBadge mark={row.original.mark} />,
    },
    {
      id: "payload",
      accessorFn: (row) => submissionText(row),
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Submitted")} />,
      meta: { label: "Submitted" },
      cell: ({ row }) => (
        <span className="line-clamp-2 break-all text-xs text-muted-foreground">
          {submissionText(row.original)}
        </span>
      ),
    },
    {
      accessorKey: "pagePath",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Path")} />,
      meta: { label: "Path" },
      cell: ({ row }) => <div className="max-w-xs break-all font-mono text-xs">{row.original.pagePath || "—"}</div>,
    },
    {
      accessorKey: "locale",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Language")} />,
      meta: { label: "Language" },
      cell: ({ row }) => row.original.locale || "—",
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Received")} />,
      meta: { label: "Received" },
      cell: ({ row }) => format(new Date(row.original.createdAt), "yyyy-MM-dd HH:mm:ss"),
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
            <Button
              data-chat-submission-action={row.original.id}
              variant="ghost"
              className="h-8 w-8 p-0"
              disabled={actionsDisabled}
            >
              <span className="sr-only">{t("Open submission actions")}</span>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => onView(row.original)}>{t("View details")}</DropdownMenuItem>
            {chatMarkMenuItems(row.original.mark, (mark) => onMark(row.original, mark))}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];
}

function submissionText(row: ChatSubmissionRow) {
  if (row.payload.kind === "choice") {
    return chatSubmissionChoices(row.payload).join(", ");
  }
  return (row.payload.fields ?? []).map((field) => `${field.label}: ${field.value}`).join("; ");
}
