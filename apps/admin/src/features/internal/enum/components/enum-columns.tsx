import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import type { EnumNode } from "../lib/enum";
import { t, msg } from "@admin/common/i18n";


export function createEnumColumns(): AppTableColumnDef<EnumNode>[] {
  return [
    {
      accessorKey: "label",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Catalog / item")} />,
      meta: { label: "Catalog / item" },
      cell: ({ row }) => (
        <div>
          <div className="font-medium">{row.original.label}</div>
          <div className="font-mono text-xs text-muted-foreground">
            {row.original.kind === "catalog" ? row.original.key : row.original.code}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "kind",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Type")} />,
      meta: { label: "Type" },
      cell: ({ row }) =>
        t(row.original.kind === "catalog" ? msg("Catalog") : msg("Item")),
    },
    {
      accessorKey: "visibility",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Visibility")} />,
      meta: { label: "Visibility" },
      cell: ({ row }) =>
        row.original.visibility
          ? t(
              row.original.visibility === "public"
                ? msg("Public")
                : row.original.visibility === "private"
                  ? msg("Private")
                  : row.original.visibility,
            )
          : "—",
    },
  ];
}
