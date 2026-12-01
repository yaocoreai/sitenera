import { t } from "@admin/common/i18n";
import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { ChatLibraryRow } from "@admin/api/modules/chat";
import { chatLibraryKindLabel, chatMessageTypeLabel } from "../lib/chat";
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
  onEdit: (row: ChatLibraryRow) => void;
  onDelete: (row: ChatLibraryRow) => void;
  actionsDisabled?: boolean;
};

export function createChatMessageColumns(options?: Options): AppTableColumnDef<ChatLibraryRow>[] {
  const columns: AppTableColumnDef<ChatLibraryRow>[] = [
    {
      accessorKey: "kind",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Kind")} />,
      meta: { label: "Kind" },
      cell: ({ row }) => t(chatLibraryKindLabel(row.original.kind)),
    },
    {
      accessorKey: "type",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Type")} />,
      meta: { label: "Type" },
      cell: ({ row }) => t(chatMessageTypeLabel(row.original.type)),
    },
    {
      accessorKey: "keywords",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Keywords")} />,
      meta: { label: "Keywords" },
    },
    {
      accessorKey: "prompt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Prompt")} />,
      meta: { label: "Prompt" },
      cell: ({ row }) => <Truncated text={row.original.prompt} />,
    },
    {
      accessorKey: "remark",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Remark")} />,
      meta: { label: "Remark" },
      cell: ({ row }) => <Truncated text={row.original.remark} />,
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated")} />,
      meta: { label: "Updated" },
      cell: ({ row }) => format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm:ss"),
    },
  ];
  if (!options) return columns;
  const { onEdit, onDelete, actionsDisabled = false } = options;
  columns.push({
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 72,
      meta: { pin: "right", label: "Actions" },
      cell: ({ row }) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="h-8 w-8 p-0" disabled={actionsDisabled}>
              <span className="sr-only">{t("Open message actions")}</span>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onEdit(row.original)}>{t("Edit")}</DropdownMenuItem>
            <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => onDelete(row.original)}>
              {t("Delete")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
  });
  return columns;
}

function Truncated({ text }: { text: string }) {
  if (!text) return null;
  return <span className="block max-w-xs truncate" title={text}>{text}</span>;
}
