import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { memberApi, type MemberAccountRow, type MemberAccountStatus } from "@admin/api/modules/member";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { useRouter } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { createMemberAccountColumns } from "../components/member-account-columns";
import { MemberStatusSummary } from "../components/member-summary";
import { MEMBER_ACCOUNTS_MENU_NODE_KEY, memberAccountStatuses, memberAccountsQueryKey, memberPageSizeOptions, memberStatusLabel, toErrorMessage } from "../lib/member";
import { t, msg } from "@admin/common/i18n";

const filterSchema = z.object({
  status: z.union([z.literal(""), z.enum(memberAccountStatuses)]),
  keyword: z.string(),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { status: "", keyword: "" };

export default function MemberAccountsPage() {
  const router = useRouter();
  const client = useQueryClient();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(memberPageSizeOptions[0]);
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
  const status = filters.status;
  const queryKey = memberAccountsQueryKey({ keyword, status, page, pageSize });
  const list = useQuery({
    queryKey,
    queryFn: () => memberApi.accounts({ page, pageSize, ...(keyword ? { keyword } : {}), ...(status ? { status } : {}) }),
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
  const setStatus = useCallback((targets: readonly MemberAccountRow[], next: MemberAccountStatus) => {
    if (batchLocked()) return;
    const pending = targets.filter((row) => row.status !== next);
    if (!pending.length) {
      toast.message(t("No accounts were updated"));
      return;
    }
    const label = t(memberStatusLabel(next));
    void runBatch({
      items: pending,
      prepare: (items) => latestListedRows(client.getQueryData<{ items?: MemberAccountRow[] }>(queryKey)?.items, items),
      execute: async (row) => {
        await memberApi.setStatus({ id: row.id, status: next });
        return row.id;
      },
      onSettled: async (updatedIds, failure) => {
        if (updatedIds.length) {
          toast.success(updatedIds.length === 1 ? t("Set 1 account {label}", { label: label }) : t("Set {length} accounts {label}", { length: updatedIds.length, label: label }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to update account")));
        else if (!updatedIds.length) toast.message(t("No accounts were updated"));
        try {
          await client.invalidateQueries({ queryKey: ["member"] });
        } catch {
          // Updated rows stay selected until the list reloads.
        }
      },
    });
  }, [batchLocked, client, queryKey, runBatch]);
  const columns = useMemo(
    () => createMemberAccountColumns({
      actionsDisabled: batchPending,
      onOpenSessions: (row) => router.push(`/member/sessions?accountId=${row.id}`),
      onStatus: (row, next) => setStatus([row], next),
    }),
    [batchPending, router, setStatus],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      {
        name: "status",
        label: "Status",
        type: "select",
        options: [
          { label: msg("All statuses"), value: "" },
          ...memberAccountStatuses.map((value) => ({ label: memberStatusLabel(value), value })),
        ],
      },
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Account, name, or email") },
    ],
    [],
  );
  return (
    <AccessPageGuard nodeKey={MEMBER_ACCOUNTS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Accounts")}
          description={t("Member accounts. Inactive members cannot sign in. Existing tokens last until they expire.")}
        />
        <MemberStatusSummary
          counts={list.data?.summary}
          scope={JSON.stringify([keyword])}
          active={status}
          disabled={batchPending}
          onSelect={(next) => {
            if (batchLocked()) return;
            setFilters((current) => ({ ...current, status: current.status === next ? "" : next }));
            resetSelection();
            setPage(1);
          }}
        />
        <AppDataView<Filters, MemberAccountRow>
          className="w-full min-w-0"
          filterForm={{
            urlQuery: false,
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
            filterCount: [status, keyword].filter(Boolean).length,
            selection: batchSelection(selectedRows.length, memberAccountStatuses.map((next) => ({
              key: `set-${next}`,
              label: t("Set {status}", { status: t(memberStatusLabel(next)) }),
              onClick: () => setStatus(selectedRows, next),
            }))),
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
            pageSizeOptions: [...memberPageSizeOptions],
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
