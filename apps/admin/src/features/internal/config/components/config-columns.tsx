import { format } from "date-fns";

import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import type { ConfigRecord } from "../lib/config";
import { t, msg } from "@admin/common/i18n";


export function createConfigColumns(): AppTableColumnDef<ConfigRecord>[] {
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
      accessorKey: "encoding",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Encoding")} />,
      meta: { label: "Encoding" },
      size: 120,
      cell: ({ row }) => t(row.original.encoding),
    },
    {
      accessorKey: "visibility",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Visibility")} />,
      meta: { label: "Visibility" },
      size: 120,
      cell: ({ row }) =>
        t(row.original.visibility === "public" ? msg("Public") : row.original.visibility === "private" ? msg("Private") : row.original.visibility),
    },
    {
      accessorKey: "version",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Version")} />,
      meta: { label: "Version" },
      size: 120,
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated at")} />,
      meta: { label: "Updated at" },
      size: 180,
      cell: ({ row }) => format(new Date(row.original.updatedAt), "yyyy-MM-dd HH:mm:ss"),
    },
  ];
}
