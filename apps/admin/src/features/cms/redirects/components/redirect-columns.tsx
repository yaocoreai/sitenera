import { format } from 'date-fns';
import { MoreHorizontal } from 'lucide-react';

import { AppTableColumnHeader, type AppTableColumnDef } from '@admin/common/table';
import { Badge } from '@admin/common/ui/badge';
import { Button } from '@admin/common/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@admin/common/ui/dropdown-menu';
import type { RedirectRow } from '../lib/redirect';
import { t } from "@admin/common/i18n";

type RedirectColumnsOptions = {
  canUpdate: boolean;
  canDelete: boolean;
  pendingRedirectId?: string | null;
  selectionLocked?: boolean;
  onEdit: (redirect: RedirectRow) => void;
  onDelete: (redirect: RedirectRow) => void;
};

export function createRedirectColumns({
  canUpdate,
  canDelete,
  pendingRedirectId,
  selectionLocked = false,
  onEdit,
  onDelete,
}: RedirectColumnsOptions): AppTableColumnDef<RedirectRow>[] {
  return [
    {
      accessorKey: 'fromPath',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Paths")} />,
      meta: { label: 'Paths' },
      cell: ({ row }) => (
        <div className='space-y-1'>
          <div className='break-all font-medium'>{row.original.fromPath}</div>
          <div className='break-all text-xs text-muted-foreground'>{row.original.toPath}</div>
        </div>
      ),
    },
    {
      id: 'scope',
      accessorFn: (redirect) => redirect.host ?? 'All domains',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Domain")} />,
      meta: { label: 'Domain' },
      cell: ({ row }) => <div className='text-sm'>{row.original.host ?? t("All domains")}</div>,
    },
    {
      accessorKey: 'statusCode',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("HTTP status")} />,
      meta: { label: 'HTTP status' },
      cell: ({ row }) => (
        <Badge variant='outline'>{row.original.statusCode} {row.original.statusCode === 301 ? t("Permanent") : t("Temporary")}</Badge>
      ),
    },
    {
      accessorKey: 'remark',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Remark")} />,
      meta: { label: 'Remark' },
      cell: ({ row }) => (
        <span className='line-clamp-2 text-sm text-muted-foreground'>{row.original.remark || t("No remark")}</span>
      ),
    },
    {
      accessorKey: 'updatedAt',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated at")} />,
      meta: { label: 'Updated at' },
      cell: ({ row }) => format(new Date(row.original.updatedAt), 'yyyy-MM-dd HH:mm:ss'),
    },
    {
      id: 'actions',
      header: 'Actions',
      enableHiding: false,
      size: 72,
      meta: { pin: 'right', label: 'Actions' },
      cell: ({ row }) => {
        const redirect = row.original;
        if ((!canUpdate && !canDelete) || selectionLocked || pendingRedirectId === redirect.id) return null;

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant='ghost' className='h-8 w-8 p-0'>
                <span className='sr-only'>{t("Open redirect actions")}</span>
                <MoreHorizontal className='size-4' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              {canUpdate ? <DropdownMenuItem onClick={() => onEdit(redirect)}>{t("Edit")}</DropdownMenuItem> : null}
              {canDelete ? (
                <DropdownMenuItem className='text-destructive focus:text-destructive' onClick={() => onDelete(redirect)}>
                  {t("Delete")}</DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];
}
