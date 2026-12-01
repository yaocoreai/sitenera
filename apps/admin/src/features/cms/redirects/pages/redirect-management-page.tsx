import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnOrderState, VisibilityState } from '@tanstack/react-table';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';

import { AccessPageGuard, useAccess } from '@admin/common/access';
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from '@admin/common/data';
import type { FormFieldSchema } from '@admin/common/form/types';
import { HttpError } from '@admin/api/http/error';
import { PageHeader } from '@admin/common/shell/page-header';
import { useConfirm } from '@admin/common/ui/confirm-provider';
import { useCmsSite } from '../../site/site-state';
import { createRedirectColumns } from '../components/redirect-columns';
import { RedirectSheet } from '../components/redirect-edit-sheet';
import {
  REDIRECT_ALL_SCOPE_VALUE,
  REDIRECT_CREATE_ACTION,
  REDIRECT_DELETE_ACTION,
  REDIRECT_MENU_NODE_KEY,
  REDIRECT_FROM_PATH_MAX_LENGTH,
  REDIRECT_UPDATE_ACTION,
  normalizeRedirectPath,
  toErrorMessage,
  type RedirectRow,
} from '../lib/redirect';
import { cmsRedirectApi } from "@admin/api/modules/cms-redirect";
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

const redirectQuerySchema = z.object({
  fromPath: z.string().refine(
    (value) => normalizeRedirectPath(value).length <= REDIRECT_FROM_PATH_MAX_LENGTH,
    msg('Source path must be 686 characters or fewer'),
  ),
  host: z.string(),
});
type RedirectQueryValues = z.infer<typeof redirectQuerySchema>;

const defaultFilters: RedirectQueryValues = {
  fromPath: '',
  host: REDIRECT_ALL_SCOPE_VALUE,
};
const pageSizeOptions = [10, 20, 50, 100];

export default function RedirectManagementPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { canAccessAction } = useAccess();
  const { activeSiteId, activeSite: selectedSite, isLoading: sitesLoading, error: sitesError } = useCmsSite();
  const canCreate = canAccessAction(REDIRECT_CREATE_ACTION).allowed;
  const canUpdate = canAccessAction(REDIRECT_UPDATE_ACTION).allowed;
  const canDelete = canAccessAction(REDIRECT_DELETE_ACTION).allowed;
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
  const [sheetMode, setSheetMode] = useState<'create' | 'edit'>('create');
  const [editingRedirect, setEditingRedirect] = useState<RedirectRow>();
  const editingRedirectRef = useRef(editingRedirect);
  editingRedirectRef.current = editingRedirect;
  const [createVersion, setCreateVersion] = useState(0);

  useEffect(() => {
    setPage(1);
    resetSelection();
    setSheetOpen(false);
    setEditingRedirect(undefined);
  }, [activeSiteId, resetSelection]);

  const fromPath = normalizeRedirectPath(filters.fromPath);
  const host = filters.host === REDIRECT_ALL_SCOPE_VALUE ? '' : filters.host;
  const queryFields = useMemo<FormFieldSchema<RedirectQueryValues>[]>(() => {
    const hostOptions = [
      { label: 'All domains', value: REDIRECT_ALL_SCOPE_VALUE },
      ...(selectedSite?.domains ?? []).map((domain) => ({ label: domain.host, value: domain.host })),
    ];
    if (filters.host !== REDIRECT_ALL_SCOPE_VALUE && !hostOptions.some((option) => option.value === filters.host)) {
      hostOptions.push({ label: filters.host, value: filters.host });
    }
    return [
      { name: 'fromPath', label: msg('Source path'), type: 'input', placeholder: '/aa-aa/dsfsd/fdsf' },
      {
        name: 'host',
        label: 'Domain scope',
        type: 'select',
        options: hostOptions,
      },
    ];
  }, [filters.host, selectedSite]);
  const redirectsQueryKey = ['cms', 'redirects', activeSiteId, fromPath, host, page, pageSize] as const;
  const redirectsQuery = useQuery({
    queryKey: redirectsQueryKey,
    queryFn: () => cmsRedirectApi.list({ siteId: activeSiteId,
      page,
      pageSize,
      ...(fromPath ? { fromPath } : {}),
      ...(host ? { host } : {}),
    }),
    enabled: Boolean(activeSiteId),
  });
  const deleteMutation = useMutation({
    mutationFn: (redirect: RedirectRow) => cmsRedirectApi.delete({ redirectId: redirect.id, expectedRevision: redirect.revision }),
    onSuccess: async (_result, redirect) => {
      toast.success(t("Redirect deleted"));
      dropSelectedIds([redirect.id]);
      if (editingRedirectRef.current?.id === redirect.id) {
        setSheetOpen(false);
        setEditingRedirect(undefined);
      }
      await queryClient.invalidateQueries({ queryKey: ['cms', 'redirects', redirect.siteId] });
    },
    onError: async (error, redirect) => {
      toast.error(toErrorMessage(error, msg('Failed to delete redirect')));
      await refreshStaleRedirect(error, redirect.siteId);
    },
  });
  const rows = redirectsQuery.data?.items ?? [];
  const selectedRedirects = useMemo(
    () => rows.filter((redirect) => rowSelection[redirect.id]),
    [rowSelection, rows],
  );
  const total = redirectsQuery.data?.total ?? 0;
  const loadedTotalPages = Math.max(1, Math.ceil(total / pageSize));
  const totalPages = redirectsQuery.data ? loadedTotalPages : Math.max(loadedTotalPages, page);

  useEffect(() => {
    if (redirectsQuery.isSuccess && page > totalPages) setPage(totalPages);
  }, [page, redirectsQuery.isSuccess, totalPages]);

  async function refreshStaleRedirect(error: unknown, siteId: string) {
    if (error instanceof HttpError && (error.status === 404 || error.status === 409)) {
      await queryClient.invalidateQueries({ queryKey: ['cms', 'redirects', siteId] });
    }
  }
  const pendingRedirectId = deleteMutation.isPending ? deleteMutation.variables?.id ?? null : null;
  const deleteSelected = () => {
    if (!selectedRedirects.length || !canDelete || batchLocked() || deleteMutation.isPending) return;
    const targets = selectedRedirects;
    const count = targets.length;
    const siteId = activeSiteId;
    const queryKey = redirectsQueryKey;
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: msg('Delete selected redirects?'),
        description: t("Delete {count} {entity}? This cannot be undone.", { count: count, entity: count === 1 ? t("Redirect") : t("Redirects") }),
        variant: 'destructive',
      }),
      prepare: (redirects) => latestListedRows(
        queryClient.getQueryData<{ items?: typeof redirects }>(queryKey)?.items,
        redirects,
      ),
      execute: async (redirect) => {
        await cmsRedirectApi.delete({ redirectId: redirect.id, expectedRevision: redirect.revision });
        return redirect.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropSelectedIds(removedIds);
          if (editingRedirectRef.current && removedIds.includes(editingRedirectRef.current.id)) {
            setSheetOpen(false);
            setEditingRedirect(undefined);
          }
          toast.success(t("Deleted {length} {entity}", { length: removedIds.length, entity: removedIds.length === 1 ? t("Redirect") : t("Redirects") }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, t("Failed to delete {target}", { target: failure.item.fromPath })));
        else if (!removedIds.length) toast.message(t("No redirects were deleted"));
        try {
          await queryClient.invalidateQueries({ queryKey: ['cms', 'redirects', siteId] });
        } catch {
          // Deleted redirects are already removed from the selection.
        }
      },
    });
  };
  const activeFilterCount = [
    filters.fromPath.trim(),
    filters.host !== REDIRECT_ALL_SCOPE_VALUE ? filters.host : '',
  ].filter(Boolean).length;
  const columns = useMemo(() => createRedirectColumns({
    canUpdate,
    canDelete,
    pendingRedirectId,
    selectionLocked: batchPending,
    onEdit: (redirect) => {
      if (batchLocked()) return;
      setSheetMode('edit');
      setEditingRedirect(redirect);
      setSheetOpen(true);
    },
    onDelete: (redirect) => {
      if (batchLocked() || deleteMutation.isPending) return;
      void guardBatch(async () => {
        try {
          if (await confirm({
            title: msg('Delete redirect?'),
            description: t("Delete {fromPath} → {toPath}? This cannot be undone.", { fromPath: redirect.fromPath, toPath: redirect.toPath }),
            variant: 'destructive',
          })) {
            const [latest] = latestListedRows(
              queryClient.getQueryData<{ items?: typeof rows }>(redirectsQueryKey)?.items,
              [redirect],
            );
            if (!latest) {
              dropSelectedIds([redirect.id]);
              return;
            }
            await deleteMutation.mutateAsync(latest);
          }
        } catch {
          // The mutation reports its own error.
        }
      });
    },
  }), [batchLocked, batchPending, canDelete, canUpdate, confirm, deleteMutation, dropSelectedIds, guardBatch, pendingRedirectId, queryClient, redirectsQueryKey, rows]);

  return (
    <AccessPageGuard nodeKey={REDIRECT_MENU_NODE_KEY}>
      <div className='flex flex-col gap-5'>
        <PageHeader title={t("Redirects")} description={t("Path redirects by domain. Paths match exactly, with no language folding.")} />
        <AppDataView<RedirectQueryValues, RedirectRow>
          filterForm={{
            schema: redirectQuerySchema,
            defaultValues: filters,
            fields: queryFields,
            layout: { columns: { base: 1, md: 2, xl: 3 }, maxWidth: 'full' },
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
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: activeFilterCount,
            leftActions: canCreate && selectedSite ? [{
              key: 'create-redirect',
              label: 'Create redirect',
              icon: <Plus className='size-4' />,
              variant: 'default',
              disabled: batchPending,
              onClick: () => {
                if (batchLocked()) return;
                setSheetMode('create');
                setEditingRedirect(undefined);
                setCreateVersion((value) => value + 1);
                setSheetOpen(true);
              },
            }] : [],
            selection: canDelete ? batchSelection(selectedRedirects.length, [{
              key: 'delete-selected-redirects',
              label: msg('Delete selected'),
              variant: 'destructive',
              onClick: deleteSelected,
            }]) : undefined,
            right: (
              <AppDataViewOptions<RedirectRow>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: rows,
            columns,
            getRowId: (redirect) => redirect.id,
            enableRowSelection: canDelete,
            ...tableSelection,
            emptyMessage: msg('No redirects'),
            isLoading: redirectsQuery.data === undefined && (sitesLoading || redirectsQuery.isLoading),
            isError: (Boolean(sitesError) && !selectedSite) || (redirectsQuery.isError && redirectsQuery.data === undefined),
            errorMessage: toErrorMessage(
              redirectsQuery.error ?? sitesError,
              msg('Failed to load redirects. Try again later.'),
            ),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
          pagination={{
            total,
            selectedCount: selectedRedirects.length,
            page,
            totalPages,
            pageSize,
            pageSizeOptions,
            isLocked: batchLocked,
            onPageChange: (value) => {
              if (value === page) return;
              setPage(value);
              resetSelection();
            },
            onPageSizeChange: (value) => {
              if (value === pageSize) return;
              setPageSize(value);
              setPage(1);
              resetSelection();
            },
          }}
        />
      </div>
      {selectedSite ? (
        <RedirectSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          mode={sheetMode}
          site={selectedSite}
          redirect={editingRedirect}
          createVersion={createVersion}
        />
      ) : null}
    </AccessPageGuard>
  );
}
