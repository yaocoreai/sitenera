import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import type { CacheKey } from "@admin/api/modules/cache";
import { t } from "@admin/common/i18n";


export function createCacheColumns(): AppTableColumnDef<CacheKey>[] {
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
  ];
}
