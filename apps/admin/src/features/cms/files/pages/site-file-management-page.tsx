import { useEffect, useMemo, useState } from 'react';
import type { ColumnOrderState, VisibilityState } from '@tanstack/react-table';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';

import { AccessPageGuard, useAccess } from '@admin/common/access';
import { invalidateResolveCache } from '@admin/common/query/resolve-cached';
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from '@admin/common/data';
import type { FormFieldSchema } from '@admin/common/form/types';
import { PageHeader } from '@admin/common/shell/page-header';
import { useConfirm } from '@admin/common/ui/confirm-provider';
import { useCmsSite } from '../../site/site-state';
import { createSiteFileColumns } from '../components/site-file-columns';
import { SiteFileSheet } from '../components/site-file-edit-sheet';
import {
  SITE_FILE_CREATE_ACTION,
  SITE_FILE_DELETE_ACTION,
  SITE_FILE_MENU_NODE_KEY,
  SITE_FILE_UPDATE_ACTION,
  siteFileContentFilters,
  siteFileContentSearchText,
  siteFileFilterOptions,
  matchesSiteFileContentFilter,
  type SiteFileRow,
  toErrorMessage,
} from '../lib/site-file';
import { cmsApi } from "@admin/api/modules/cms";
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

const querySchema = z.object({
  keyword: z.string(),
  contentType: z.enum(siteFileContentFilters),
});
type QueryValues = z.infer<typeof querySchema>;
const defaultFilters: QueryValues = { keyword: '', contentType: 'all' };
const pageSizeOptions = [10, 20, 50, 100];

export default function SiteFileManagementPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { canAccessAction } = useAccess();
  const { activeSiteId, activeSite: selectedSite, isLoading: sitesLoading, error: sitesError } = useCmsSite();
  const canCreate = canAccessAction(SITE_FILE_CREATE_ACTION).allowed;
  const canUpdate = canAccessAction(SITE_FILE_UPDATE_ACTION).allowed;
  const canDelete = canAccessAction(SITE_FILE_DELETE_ACTION).allowed;
  const [filters, setFilters] = useState(defaultFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    dropIds: dropSelectedIds,
    tableSelection,
    selection: batchSelection,
    run: runBatch,
    guard: guardBatch,
  } = useAppDataBatch();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingFile, setEditingFile] = useState<SiteFileRow>();
  const [createVersion, setCreateVersion] = useState(0);

  useEffect(() => {
    resetSelection();
    setPage(1);
    setSheetOpen(false);
    setEditingFile(undefined);
  }, [activeSiteId, resetSelection]);
  const filesQueryKey = ['cms', 'files', activeSiteId] as const;
  const filesQuery = useQuery({
    queryKey: filesQueryKey,
    queryFn: () => cmsApi.file.list({ siteId: activeSiteId }),
    enabled: Boolean(activeSiteId),
  });
  const filteredRows = useMemo(() => {
    const keyword = filters.keyword.trim().toLowerCase();
    return ((filesQuery.data ?? []) as any[]).filter((file) => {
      if (!matchesSiteFileContentFilter(file.content, filters.contentType)) return false;
      if (!keyword) return true;
      return [file.path, siteFileContentSearchText(file)].some((value) => value?.toLowerCase().includes(keyword));
    });
  }, [filesQuery.data, filters]);
  const total = filteredRows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, totalPages);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  const rows = filteredRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const selectedFiles = useMemo(
    () => (filteredRows as SiteFileRow[]).filter((file) => rowSelection[file.id]),
    [filteredRows, rowSelection],
  );

  const deleteMutation = useMutation({
    mutationFn: (file: SiteFileRow) => cmsApi.file.delete({ siteFileId: file.id, expectedRevision: file.revision }),
    onSuccess: async (_response, file) => {
      dropSelectedIds([file.id]);
      if (editingFile?.id === file.id) {
        setSheetOpen(false);
        setEditingFile(undefined);
      }
      toast.success(t("Site file deleted"));
      await queryClient.invalidateQueries({ queryKey: ['cms', 'files', file.siteId] });
      await invalidateResolveCache(queryClient, ['cms-file']);
    },
    onError: (error) => toast.error(toErrorMessage(error, msg('Failed to delete site file'))),
  });
  const deleteSelected = () => {
    if (!selectedFiles.length || !canDelete || batchLocked() || deleteMutation.isPending) return;
    const targets = selectedFiles;
    const count = targets.length;
    const siteId = activeSiteId;
    const queryKey = filesQueryKey;
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: msg('Delete selected site files?'),
        description: t("Delete {count} {entity}? This cannot be undone.", { count: count, entity: count === 1 ? t("site file") : t("site files") }),
        variant: 'destructive',
      }),
      prepare: (files) => latestListedRows(queryClient.getQueryData<SiteFileRow[]>(queryKey), files),
      execute: async (file) => {
        await cmsApi.file.delete({ siteFileId: file.id, expectedRevision: file.revision });
        return file.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropSelectedIds(removedIds);
          if (editingFile && removedIds.includes(editingFile.id)) {
            setSheetOpen(false);
            setEditingFile(undefined);
          }
          toast.success(t("Deleted {length} {entity}", { length: removedIds.length, entity: removedIds.length === 1 ? t("site file") : t("site files") }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, t("Failed to delete {target}", { target: failure.item.path })));
        else if (!removedIds.length) toast.message(t("No site files were deleted"));
        try {
          await queryClient.invalidateQueries({ queryKey: ['cms', 'files', siteId] });
          await invalidateResolveCache(queryClient, ['cms-file']);
        } catch {
          // Deleted rows are already removed from the selection. A failed refresh must not hide the other rows.
        }
      },
    });
  };
  const pendingFileId = deleteMutation.isPending ? deleteMutation.variables?.id : null;
  const columns = useMemo(() => selectedSite ? createSiteFileColumns({
    site: selectedSite,
    canUpdate,
    canDelete,
    pendingFileId,
    selectionLocked: batchPending,
    onEdit: (file) => {
      if (batchLocked()) return;
      setEditingFile(file);
      setSheetOpen(true);
    },
    onDelete: (file) => {
      if (batchLocked() || deleteMutation.isPending) return;
      void guardBatch(async () => {
        try {
          if (await confirm({ title: msg('Delete site file?'), description: t("Delete {path}? This cannot be undone.", { path: file.path }), variant: 'destructive' })) {
            const [latest] = latestListedRows(queryClient.getQueryData<SiteFileRow[]>(filesQueryKey), [file]);
            if (!latest) {
              dropSelectedIds([file.id]);
              return;
            }
            await deleteMutation.mutateAsync(latest);
          }
        } catch {
          // The mutation reports its own error.
        }
      });
    },
  }) : [], [batchLocked, batchPending, canDelete, canUpdate, confirm, deleteMutation, dropSelectedIds, filesQueryKey, guardBatch, pendingFileId, queryClient, selectedSite]);
  const queryFields = useMemo<FormFieldSchema<QueryValues>[]>(() => [
    { name: 'keyword', label: 'Keywords', type: 'input', placeholder: msg('Search path, content type, or content') },
    { name: 'contentType', label: msg('Content'), type: 'select', options: siteFileFilterOptions },
  ], []);
  const activeFilterCount = [filters.keyword.trim(), filters.contentType !== 'all' ? filters.contentType : ''].filter(Boolean).length;

  return (
    <AccessPageGuard nodeKey={SITE_FILE_MENU_NODE_KEY}>
      <div className='flex min-w-0 flex-col gap-5'>
        <PageHeader title={t("Site file management")} description={t("Public text, Asset, or URL files by domain. Paths match exactly, with no language folding.")} />
        <AppDataView<QueryValues, SiteFileRow>
          className='w-full min-w-0'
          filterForm={{
            schema: querySchema,
            defaultValues: filters,
            fields: queryFields,
            layout: { columns: { base: 1, md: 2, xl: 4 }, maxWidth: 'full' },
            disabled: batchPending,
            onSubmit: async (values) => {
              if (batchLocked()) return;
              setFilters(values);
              resetSelection();
              setPage(1);
            },
            onReset: () => {
              if (batchLocked()) return;
              setFilters(defaultFilters);
              resetSelection();
              setEditingFile(undefined);
              setSheetOpen(false);
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: activeFilterCount,
            leftActions: canCreate && selectedSite ? [{
              key: 'create-site-file', label: 'Create site file', icon: <Plus className='size-4' />, variant: 'default',
              disabled: batchPending,
              onClick: () => {
                if (batchLocked()) return;
                setEditingFile(undefined);
                setCreateVersion((value) => value + 1);
                setSheetOpen(true);
              },
            }] : [],
            selection: canDelete ? batchSelection(selectedFiles.length, [{
              key: 'delete-selected-site-files',
              label: msg('Delete selected'),
              variant: 'destructive',
              onClick: deleteSelected,
            }]) : undefined,
            right: <AppDataViewOptions<SiteFileRow> columns={columns} columnVisibility={columnVisibility} columnOrder={columnOrder} onColumnVisibilityChange={setColumnVisibility} onColumnOrderChange={setColumnOrder} />,
          }}
          table={{
            data: rows,
            columns,
            getRowId: (file) => file.id,
            enableRowSelection: canDelete,
            ...tableSelection,
            emptyMessage: selectedSite ? msg('No site files') : 'Site could not be loaded',
            isLoading: filesQuery.data === undefined && (sitesLoading || filesQuery.isLoading),
            isError: (Boolean(sitesError) && !selectedSite) || (filesQuery.isError && filesQuery.data === undefined),
            errorMessage: msg('Failed to load CMS sites or site files. Try again later.'),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
          pagination={{ total, selectedCount: selectedFiles.length, page: currentPage, totalPages, pageSize, pageSizeOptions, onPageChange: setPage, onPageSizeChange: (value) => { setPageSize(value); setPage(1); } }}
        />
      </div>
      {selectedSite ? <SiteFileSheet open={sheetOpen} onOpenChange={setSheetOpen} site={selectedSite} file={editingFile} createVersion={createVersion} /> : null}
    </AccessPageGuard>
  );
}
