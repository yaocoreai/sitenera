import { format } from "date-fns";

import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import type { TranslationRecord } from "../lib/translation";
import { t } from "@admin/common/i18n";


export function createTranslationColumns(): AppTableColumnDef<TranslationRecord>[] {
  return [
    {
      accessorKey: "key",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Key")} />,
      meta: { label: "Key", className: "overflow-hidden" },
      cell: ({ row }) => (
        <span className="block max-w-full truncate font-mono text-xs" title={row.original.key}>
          {row.original.key}
        </span>
      ),
    },
    {
      accessorKey: "locale",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Locale")} />,
      meta: { label: "Locale" },
    },
    {
      accessorKey: "sourceVersion",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Source version")} />,
      meta: { label: "Source version" },
      cell: ({ row }) => row.original.sourceVersion ?? "—",
    },
    {
      accessorKey: "origin",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Origin")} />,
      meta: { label: "Origin" },
      cell: ({ row }) => row.original.origin ?? "—",
    },
    {
      accessorKey: "revision",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Revision")} />,
      meta: { label: "Revision" },
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated at")} />,
      meta: { label: "Updated at" },
      cell: ({ row }) => format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm:ss"),
    },
  ];
}
