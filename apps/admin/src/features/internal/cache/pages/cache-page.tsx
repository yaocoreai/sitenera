import { useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { createCacheColumns } from "../components/cache-columns";
import { CacheExpandedValue } from "../components/cache-value";
import { cacheApi, type CacheKey } from "@admin/api/modules/cache";
import { t, msg } from "@admin/common/i18n";


const querySchema = z.object({
  key: z.string().refine((value) => value.trim().length <= 1024, msg("Key filters are at most 1024 characters")),
});
type QueryValues = z.infer<typeof querySchema>;
const defaults: QueryValues = { key: "" };

function requestError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}


export default function CachePage() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    tableSelection,
    selection: batchSelection,
    guard: guardBatch,
  } = useAppDataBatch();
  const key = filters.key.trim();
  const viewKey = `${key}\n${page}\n${pageSize}`;
  const [seenView, setSeenView] = useState(viewKey);
  const viewChanged = seenView !== viewKey;
  if (viewChanged) {
    setSeenView(viewKey);
    resetSelection();
  }
  const selection = viewChanged ? {} : rowSelection;
  const recordsQuery = useQuery({
    queryKey: ["internal", "cache", key, page, pageSize],
    queryFn: () => cacheApi.list({
      page,
      pageSize,
      ...(key ? { key } : {}),
    }),
  });
  const items = recordsQuery.data?.items ?? [];
  const selectedKeys = items.filter((entry) => selection[entry.key]).map((entry) => entry.key);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["internal", "cache"] });
  };
  const removeSelected = useMutation({
    mutationFn: (keys: readonly string[]) => cacheApi.deleteBatch(keys),
    onSuccess: async (result, keys) => {
      toast.success(
        result.deleted === 1
          ? t("Removed {deleted} cache entry.", { deleted: result.deleted })
          : t("Removed {deleted} cache entries.", { deleted: result.deleted }),
      );
      resetSelection();
      if (keys.length >= items.length && page > 1) setPage((current) => Math.max(1, current - 1));
      await refresh();
    },
    onError: (error) => {
      toast.error(requestError(error, msg("Failed to remove cache entries.")));
    },
  });
  const clearAll = useMutation({
    mutationFn: () => cacheApi.clear(),
    onSuccess: async (result) => {
      toast.success(
        result.removed === 0
          ? t("Cache is already empty.")
          : result.removed === 1
            ? t("Cleared {removed} cache entry.", { removed: result.removed })
            : t("Cleared {removed} cache entries.", { removed: result.removed }),
      );
      resetSelection();
      setPage(1);
      await refresh();
    },
    onError: (error) => {
      toast.error(requestError(error, msg("Failed to clear cache.")));
    },
  });
  const pending = batchPending || removeSelected.isPending || clearAll.isPending;
  const columns = useMemo(() => createCacheColumns(), []);
  const fields = useMemo<FormFieldSchema<QueryValues>[]>(
    () => [
      { name: "key", label: msg("Key contains"), type: "input", placeholder: "config:record:" },
    ],
    [],
  );
  const total = recordsQuery.data?.total ?? 0;
  const clearDisabled =
    pending ||
    recordsQuery.isLoading ||
    (recordsQuery.isError && recordsQuery.data === undefined) ||
    (!key && total === 0);
  return (
    <AccessPageGuard nodeKey="internal-cache">
      <div className="flex flex-col gap-5">
        <PageHeader
          title={t("Cache")}
          description={t("Cache keys. Expand a row to read it, then remove selected keys or clear all. Older file entries stay hidden until rewritten.")}
        />
        <AppDataView<QueryValues, CacheKey>
          filterForm={{
            schema: querySchema,
            defaultValues: filters,
            fields,
            layout: { columns: { base: 1, md: 1 }, maxWidth: "full" },
            disabled: batchPending,
            onSubmit: async (values) => {
              if (batchLocked()) return;
              setFilters(values);
              setPage(1);
            },
            onReset: () => {
              if (batchLocked()) return;
              setFilters(defaults);
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: key ? 1 : 0,
            leftActions: [
              {
                key: "clear-all",
                label: msg("Clear all"),
                variant: "outline",
                disabled: clearDisabled,
                onClick: () => {
                  if (batchLocked() || clearDisabled) return;
                  void guardBatch(async () => {
                    if (
                      !(await confirm({
                        title: msg("Clear all cache entries?"),
                        description: msg("Every cache entry is removed, including entries outside this page and filter. Sign-in is stored in this cache, so you will need to sign in again."),
                        confirmText: msg("Clear all"),
                        variant: "destructive",
                      }))
                    )
                      return;
                    try {
                      await clearAll.mutateAsync();
                    } catch {
                      // The mutation reports its own error.
                    }
                  });
                },
              },
            ],
            selection: batchSelection(selectedKeys.length, [
              {
                key: "remove-selected",
                label: t("Remove selected ({length})", { length: selectedKeys.length }),
                variant: "destructive",
                disabled: removeSelected.isPending || clearAll.isPending,
                onClick: () => {
                  if (batchLocked()) return;
                  const keys = selectedKeys;
                  void guardBatch(async () => {
                    if (
                      !(await confirm({
                        title:
                          keys.length === 1
                            ? t("Remove {length} selected cache entry?", { length: keys.length })
                            : t("Remove {length} selected cache entries?", { length: keys.length }),
                        description: msg("The selected keys are deleted."),
                        confirmText: msg("Remove selected"),
                        variant: "destructive",
                      }))
                    )
                      return;
                    try {
                      await removeSelected.mutateAsync(keys);
                    } catch {
                      // The mutation reports its own error.
                    }
                  });
                },
              },
            ]),
            right: (
              <AppDataViewOptions<CacheKey>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: items,
            columns,
            getRowId: (entry) => entry.key,
            expandable: {
              renderExpandedContent: (entry) => <CacheExpandedValue cacheKey={entry.key} />,
            },
            enableRowSelection: true,
            ...tableSelection,
            rowSelection: selection,
            emptyMessage: msg("No cache entries"),
            isLoading: recordsQuery.isLoading,
            isError: recordsQuery.isError && recordsQuery.data === undefined,
            errorMessage: requestError(recordsQuery.error, msg("Failed to load cache entries.")),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
          pagination={{
            total,
            page,
            totalPages: Math.max(1, recordsQuery.data?.pageCount ?? Math.ceil(total / pageSize)),
            pageSize,
            pageSizeOptions: [10, 20, 50, 100],
            isLocked: batchLocked,
            onPageChange: (next) => {
              setPage(next);
            },
            onPageSizeChange: (next) => {
              setPageSize(next);
              setPage(1);
            },
          }}
        />
      </div>
    </AccessPageGuard>
  );
}
