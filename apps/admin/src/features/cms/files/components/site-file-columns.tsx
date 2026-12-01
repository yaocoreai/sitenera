import { format } from 'date-fns';
import { MoreHorizontal } from 'lucide-react';

import { AppTableColumnHeader, type AppTableColumnDef } from '@admin/common/table';
import { Button } from '@admin/common/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@admin/common/ui/dropdown-menu';
import { siteFileContentKind, siteFilePublicHref, siteFileTypeLabels, type SiteFileRow, type SiteRow } from '../lib/site-file';
import { t } from "@admin/common/i18n";

type SiteFileColumnsOptions = {
  site: SiteRow;
  canUpdate: boolean;
  canDelete: boolean;
  pendingFileId?: string | null;
  selectionLocked?: boolean;
  onEdit: (file: SiteFileRow) => void;
  onDelete: (file: SiteFileRow) => void;
};

export function createSiteFileColumns({ site, canUpdate, canDelete, pendingFileId, selectionLocked = false, onEdit, onDelete }: SiteFileColumnsOptions): AppTableColumnDef<SiteFileRow>[] {
  const domainHosts = new Map(site.domains.map((domain) => [domain.id, domain.host]));
  return [
    {
      accessorKey: 'path',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Path")} />,
      meta: { label: 'Path' },
      cell: ({ row }) => {
        const href = siteFilePublicHref(site, row.original);
        const path = row.original.path;
        return (
          <div className='flex min-w-0 flex-col gap-0.5 py-0.5'>
            {href ? (
              <a
                className='font-mono text-sm text-primary underline-offset-4 hover:underline'
                href={href}
                rel='noreferrer'
                target='_blank'
                title={href}
              >
                {path}
              </a>
            ) : (
              <span className='font-mono text-sm'>{path}</span>
            )}
            <span className='text-xs text-muted-foreground'>{t(siteFileTypeLabels[siteFileContentKind(row.original.content)])}</span>
          </div>
        );
      },
    },
    {
      id: 'mediaType',
      accessorFn: (file) => typeof file.contentType === 'string' ? file.contentType : '',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Content type")} />,
      meta: { label: 'Content type' },
      cell: ({ row }) => typeof row.original.contentType === 'string' && row.original.contentType
        ? <span className='font-mono text-sm'>{row.original.contentType}</span>
        : <span className='text-muted-foreground'>—</span>,
    },
    {
      id: 'scope',
      accessorFn: (file) => file.domainId ? domainHosts.get(file.domainId) ?? file.domainId : 'All site domains',
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Domain")} />,
      meta: { label: 'Domain' },
      cell: ({ row }) => (
        <div className='text-sm'>
          {row.original.domainId ? domainHosts.get(row.original.domainId) ?? row.original.domainId : t("All site domains")}
        </div>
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
        const file = row.original;
        if ((!canUpdate && !canDelete) || selectionLocked || pendingFileId === file.id) return null;
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant='ghost' className='h-8 w-8 p-0'><span className='sr-only'>{t("Open site file actions")}</span><MoreHorizontal className='size-4' /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              {canUpdate ? <DropdownMenuItem onClick={() => onEdit(file)}>{t("Edit")}</DropdownMenuItem> : null}
              {canDelete ? <DropdownMenuItem className='text-destructive focus:text-destructive' onClick={() => onDelete(file)}>{t("Delete")}</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];
}
