import { AppTableColumnHeader, type AppTableColumnDef } from '@admin/common/table';
import { Badge } from '@admin/common/ui/badge';
import { cmsModuleKindLabel, cmsModuleKindShowsRoute, cmsModuleKindShowsVisibility } from '../../contract/module-kind.ts';
import { fieldVisibilityLabel } from '../../field/lib/field-definition';
import type { SiteModuleRow } from '../lib/site-module';
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export function createSiteModuleColumns(): AppTableColumnDef<SiteModuleRow>[] {
  return [
    {
      accessorKey: 'name',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Module")} />,
      meta: { label: 'Module' },
      cell: ({ row }) => (
        <div className="space-y-1">
          <div className="font-medium">{row.original.name}</div>
          <div className="font-mono text-xs text-muted-foreground">{row.original.key}</div>
        </div>
      ),
    },
    {
      accessorKey: 'groupKey',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Hierarchy")} />,
      meta: { label: 'Hierarchy' },
      cell: ({ row }) => <div><div className="font-mono text-sm">{row.original.groupKey}</div><div className="text-xs text-muted-foreground">{row.original.parentKey ? t("Parent: {parentKey}", { parentKey: row.original.parentKey }) : t("Root")}</div></div>,
    },
    {
      accessorKey: 'type',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Type")} />,
      meta: { label: 'Type' },
      cell: ({ row }) => (
        <Badge variant="outline">
          {t(cmsModuleKindLabel(row.original.type))}
        </Badge>
      ),
    },
    {
      accessorKey: 'visibility',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Visibility")} />,
      meta: { label: 'Visibility' },
      cell: ({ row }) => cmsModuleKindShowsVisibility(row.original.type)
        ? (
          <Badge variant="outline">
            {t(fieldVisibilityLabel(row.original.visibility))}
          </Badge>
        )
        : <span className="text-muted-foreground">—</span>,
    },
    {
      accessorKey: 'entryCount',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Entries")} />,
      size: 96,
      meta: { label: 'Entries' },
      cell: ({ row }) => <span className="tabular-nums">{formatCompactCount(row.original.entryCount)}</span>,
    },
    {
      accessorKey: 'routePrefix',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Page settings")} />,
      meta: { label: 'Page settings' },
      cell: ({ row }) => cmsModuleKindShowsRoute(row.original.type) ? <div><div className="font-mono text-sm">{row.original.routePrefix || '/'}</div><div className="text-xs text-muted-foreground">{row.original.defaultTemplateKey ?? t("No template")}</div></div> : <span className="text-muted-foreground">—</span>,
    },
    {
      accessorKey: 'status',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Status")} />,
      meta: { label: 'Status' },
      cell: ({ row }) => <Badge variant={row.original.status === 'active' ? 'default' : 'secondary'}>{row.original.status === 'active' ? t("Active") : t("Inactive")}</Badge>,
    },
  ];
}
