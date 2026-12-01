import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { guestApi, type GuestAccountRow } from "@admin/api/modules/guest";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { useRouter } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { createGuestAccountColumns } from "../components/guest-account-columns";
import { GUEST_ACCOUNTS_MENU_NODE_KEY, guestAccountsQueryKey, guestPageSizeOptions, toErrorMessage } from "../lib/guest";
import { t, msg } from "@admin/common/i18n";

const filterSchema = z.object({ keyword: z.string() });
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { keyword: "" };

export default function GuestAccountsPage() {
  const confirm = useConfirm();
  const router = useRouter();
  const client = useQueryClient();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(guestPageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    retain,
    tableSelection,
    selection: batchSelection,
    run: runBatch,
  } = useAppDataBatch();
  const keyword = filters.keyword.trim();
  const queryKey = guestAccountsQueryKey({ keyword, page, pageSize });
  const list = useQuery({
    queryKey,
    queryFn: () => guestApi.accounts({ page, pageSize, ...(keyword ? { keyword } : {}) }),
  });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedRows = useMemo(() => rows.filter((row) => rowSelection[row.id]), [rowSelection, rows]);
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const revokeRows = useCallback((targets: readonly GuestAccountRow[]) => {
    if (!targets.length || batchLocked()) return;
    const count = targets.length;
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: count === 1 ? msg("Revoke guest sessions?") : msg("Revoke selected guest sessions?"),
        description: count === 1
          ? msg("Sign out every open session for this guest. The account stays.")
          : t("Sign out every open session for {count} guests. The accounts stay.", { count: count }),
        variant: "destructive",
        confirmText: "Revoke sessions",
      }),
      prepare: (items) => latestListedRows(client.getQueryData<{ items?: GuestAccountRow[] }>(queryKey)?.items, items),
      execute: (row) => guestApi.revokeAccount({ id: row.id }),
      onSettled: async (results, failure) => {
        const revokedAccounts = results.filter((result) => result.revoked > 0).length;
        if (revokedAccounts) {
          toast.success(revokedAccounts === 1 ? t("Guest sessions revoked") : t("Revoked sessions for {revokedAccounts} guests", { revokedAccounts: revokedAccounts }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to revoke sessions")));
        else if (!revokedAccounts) toast.message(t("No sessions were revoked"));
        try {
          await client.invalidateQueries({ queryKey: ["guest"] });
        } catch {
          // The list reloads on the next visit.
        }
      },
    });
  }, [batchLocked, client, confirm, queryKey, runBatch]);
  const columns = useMemo(
    () => createGuestAccountColumns({
      actionsDisabled: batchPending,
      onOpenSessions: (row) => router.push(`/guest/sessions?accountId=${row.id}`),
      onRevoke: (row) => revokeRows([row]),
    }),
    [batchPending, revokeRows, router],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [{ name: "keyword", label: "Keyword", type: "input", placeholder: msg("Email, name, or account") }],
    [],
  );
  return (
    <AccessPageGuard nodeKey={GUEST_ACCOUNTS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader title={t("Accounts")} description={t("Guest accounts. Revoking sessions signs them out and keeps the account.")} />
        <AppDataView<Filters, GuestAccountRow>
          className="w-full min-w-0"
          filterForm={{
            schema: filterSchema,
            defaultValues: filters,
            fields: filterFields,
            layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
            disabled: batchPending,
            onSubmit: async (values) => {
              if (batchLocked()) return;
              setFilters(values);
              resetSelection();
              setPage(1);
            },
            onReset: () => {
              if (batchLocked()) return;
              setFilters(defaults);
              resetSelection();
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: keyword ? 1 : 0,
            selection: batchSelection(selectedRows.length, [{
              key: "revoke-selected-accounts",
              label: "Revoke sessions",
              variant: "destructive",
              onClick: () => revokeRows(selectedRows),
            }]),
            right: (
              <AppDataViewOptions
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
            getRowId: (row) => row.id,
            emptyMessage: msg("No accounts"),
            isLoading: list.isLoading,
            isError: list.isError && list.data === undefined,
            errorMessage: toErrorMessage(list.error, msg("Unable to load accounts.")),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
            enableRowSelection: true,
            ...tableSelection,
          }}
          pagination={{
            total,
            selectedCount: selectedRows.length,
            page,
            totalPages,
            pageSize,
            pageSizeOptions: [...guestPageSizeOptions],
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
    </AccessPageGuard>
  );
}
