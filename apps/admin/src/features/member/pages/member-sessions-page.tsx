import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { z } from "zod";

import { memberApi, type MemberSessionRow } from "@admin/api/modules/member";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { createMemberSessionColumns } from "../components/member-session-columns";
import { MemberStateSummary } from "../components/member-summary";
import { MEMBER_SESSIONS_MENU_NODE_KEY, memberPageSizeOptions, memberSessionStateLabel, memberSessionStates, memberSessionsQueryKey, toErrorMessage } from "../lib/member";
import { t, msg } from "@admin/common/i18n";

const filterSchema = z.object({
  state: z.union([z.literal(""), z.enum(memberSessionStates)]),
  accountId: z.string(),
  keyword: z.string(),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { state: "", accountId: "", keyword: "" };

export default function MemberSessionsPage() {
  const confirm = useConfirm();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const requestedAccountId = params.get("accountId") ?? "";
  const [filters, setFilters] = useState<Filters>(() => ({ ...defaults, accountId: requestedAccountId }));
  const [appliedAccountId, setAppliedAccountId] = useState(requestedAccountId);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(memberPageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({ userAgent: false });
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
  if (appliedAccountId !== requestedAccountId) {
    setAppliedAccountId(requestedAccountId);
    setFilters((current) => ({ ...current, accountId: requestedAccountId }));
    setPage(1);
    resetSelection();
  }
  const keyword = filters.keyword.trim();
  const accountId = filters.accountId.trim();
  const state = filters.state;
  const queryKey = memberSessionsQueryKey({ keyword, state, accountId, page, pageSize });
  const list = useQuery({
    queryKey,
    queryFn: () => memberApi.sessions({
      page,
      pageSize,
      ...(keyword ? { keyword } : {}),
      ...(state ? { state } : {}),
      ...(accountId ? { accountId } : {}),
    }),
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
  const replaceAccount = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set("accountId", value);
    else next.delete("accountId");
    setAppliedAccountId(value);
    setParams(next, { replace: true });
  };
  const revokeRows = useCallback((targets: readonly MemberSessionRow[]) => {
    if (batchLocked()) return;
    const open = targets.filter((row) => row.state === "active");
    if (!open.length) {
      toast.message(t("No sessions were revoked"));
      return;
    }
    const count = open.length;
    void runBatch({
      items: open,
      confirm: () => confirm({
        title: count === 1 ? msg("Revoke session?") : msg("Revoke selected sessions?"),
        description: count === 1
          ? msg("Sign out this session. The member account stays.")
          : t("Sign out {count} sessions. The member accounts stay.", { count: count }),
        variant: "destructive",
        confirmText: "Revoke",
      }),
      prepare: (items) => latestListedRows(client.getQueryData<{ items?: MemberSessionRow[] }>(queryKey)?.items, items),
      execute: async (row) => {
        await memberApi.revokeSession({ id: row.id });
        return row.id;
      },
      onSettled: async (revokedIds, failure) => {
        if (revokedIds.length) toast.success(revokedIds.length === 1 ? t("Session revoked") : t("Revoked {length} sessions", { length: revokedIds.length }));
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to revoke session")));
        else if (!revokedIds.length) toast.message(t("No sessions were revoked"));
        try {
          await client.invalidateQueries({ queryKey: ["member"] });
        } catch {
          // Revoked sessions stay selected until the list reloads.
        }
      },
    });
  }, [batchLocked, client, confirm, queryKey, runBatch]);
  const columns = useMemo(
    () => createMemberSessionColumns({ actionsDisabled: batchPending, onRevoke: (row) => revokeRows([row]) }),
    [batchPending, revokeRows],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      {
        name: "state",
        label: "State",
        type: "select",
        options: [
          { label: msg("All states"), value: "" },
          ...memberSessionStates.map((value) => ({ label: memberSessionStateLabel(value), value })),
        ],
      },
      { name: "accountId", label: "Account", type: "input", placeholder: msg("Account id") },
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Account, device, IP, or client") },
    ],
    [],
  );
  return (
    <AccessPageGuard nodeKey={MEMBER_SESSIONS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader title={t("Sessions")} description={t("Devices signed in as members. Revoking a session signs that device out.")} />
        <MemberStateSummary
          counts={list.data?.summary}
          scope={JSON.stringify([keyword, accountId])}
          active={state}
          disabled={batchPending}
          onSelect={(next) => {
            if (batchLocked()) return;
            setFilters((current) => ({ ...current, state: current.state === next ? "" : next }));
            resetSelection();
            setPage(1);
          }}
        />
        <AppDataView<Filters, MemberSessionRow>
          className="w-full min-w-0"
          filterForm={{
            urlQuery: false,
            schema: filterSchema,
            defaultValues: filters,
            fields: filterFields,
            layout: { columns: { base: 1, md: 3 }, maxWidth: "full" },
            disabled: batchPending,
            onSubmit: async (values) => {
              if (batchLocked()) return;
              const nextAccountId = values.accountId.trim();
              replaceAccount(nextAccountId);
              setFilters({ ...values, accountId: nextAccountId });
              resetSelection();
              setPage(1);
            },
            onReset: () => {
              if (batchLocked()) return;
              replaceAccount("");
              setFilters(defaults);
              resetSelection();
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: [state, accountId, keyword].filter(Boolean).length,
            selection: batchSelection(selectedRows.length, [{
              key: "revoke-selected-sessions",
              label: msg("Revoke selected"),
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
            emptyMessage: msg("No sessions"),
            isLoading: list.isLoading,
            isError: list.isError && list.data === undefined,
            errorMessage: toErrorMessage(list.error, msg("Unable to load sessions.")),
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
