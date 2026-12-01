import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnOrderState, RowSelectionState, Updater, VisibilityState } from "@tanstack/react-table";
import { z } from "zod";

import { memberApi, type MemberAccountRow } from "@admin/api/modules/member";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { memberStatusLabel } from "../lib/member";
import { t, msg } from "@admin/common/i18n";

export type MemberAccountSelection = {
  id: string;
  name: string;
  account: string;
  email: string | null;
};

const querySchema = z.object({ keyword: z.string() });
type QueryValues = z.infer<typeof querySchema>;
const emptyFilters: QueryValues = { keyword: "" };
const pageSizeOptions = [10, 20, 50, 100];

function selectionFrom(row: MemberAccountRow): MemberAccountSelection {
  return { id: row.id, name: row.name, account: row.account, email: row.email };
}

function createColumns(): AppTableColumnDef<MemberAccountRow>[] {
  return [
    {
      accessorKey: "name",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Name")} />,
      meta: { label: "Name" },
      cell: ({ row }) => <span className="break-words font-medium">{row.original.name}</span>,
    },
    {
      accessorKey: "account",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Account")} />,
      meta: { label: "Account" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.account}</span>,
    },
    {
      accessorKey: "email",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Email")} />,
      meta: { label: "Email" },
      cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.email || "—"}</span>,
    },
    {
      accessorKey: "status",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Status")} />,
      meta: { label: "Status" },
      cell: ({ row }) => (
        <Badge variant={row.original.status === "active" ? "outline" : "secondary"}>
          {t(memberStatusLabel(row.original.status))}
        </Badge>
      ),
    },
  ];
}

export function MemberAccountSelectorSheet({
  open,
  onOpenChange,
  selectedId,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedId?: string;
  onSelect: (account: MemberAccountSelection) => void;
}) {
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]!);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [selected, setSelected] = useState<MemberAccountRow | null>(null);
  const keyword = filters.keyword.trim();
  const list = useQuery({
    queryKey: ["member-account-selector", keyword, page, pageSize],
    queryFn: () => memberApi.accounts({ page, pageSize, ...(keyword ? { keyword } : {}) }),
    enabled: open,
  });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = Math.min(page, totalPages);
  const columns = useMemo(() => createColumns(), []);
  const queryFields = useMemo<FormFieldSchema<QueryValues>[]>(
    () => [{ name: "keyword", label: "Keyword", type: "input", placeholder: msg("Name, account, or email") }],
    [],
  );
  const rowSelection = useMemo<RowSelectionState>(
    () => (selected ? { [selected.id]: true } : {}),
    [selected],
  );
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  useEffect(() => {
    if (!open || !selectedId) return;
    const row = rows.find((item) => item.id === selectedId);
    if (row) setSelected(row);
  }, [open, rows, selectedId]);

  const changeSelection = (updater: Updater<RowSelectionState>) => {
    const nextRows = typeof updater === "function" ? updater(rowSelection) : updater;
    const id = Object.keys(nextRows).find((key) => nextRows[key] && key !== selected?.id) ?? Object.keys(nextRows).find((key) => nextRows[key]);
    const row = id ? rows.find((item) => item.id === id) : undefined;
    setSelected(row ?? null);
  };

  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => selected && selected.id !== selectedId ? "unsaved_form_draft" : undefined }}
      onOpenChange={onOpenChange}
      size="browser"
      title={t("Select member")}
      description={t("Choose the member account this comment is posted as.")}
      bodyClassName="flex flex-col gap-4 px-4"
      footerClassName="justify-end"
      footer={(
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
          <Button
            type="button"
            disabled={!selected}
            onClick={() => {
              if (!selected) return;
              onSelect(selectionFrom(selected));
              onOpenChange(false);
            }}
          >
            {selected
              ? t("Confirm selection ({count})", { count: 1 })
              : t("Confirm selection")}
          </Button>
        </>
      )}
    >
      <AppDataView<QueryValues, MemberAccountRow>
        className="min-w-0"
        initialFilterVisible={false}
        filterForm={{
          urlQuery: false,
          schema: querySchema,
          defaultValues: filters,
          fields: queryFields,
          layout: { columns: 1, maxWidth: "full" },
          onSubmit: async (values) => {
            setFilters(values);
            setPage(1);
          },
          onReset: () => {
            setFilters(emptyFilters);
            setPage(1);
          },
        }}
        toolbar={{
          showFilterToggle: true,
          filterCount: keyword ? 1 : 0,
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
          isLoading: list.isLoading,
          isError: list.isError && list.data === undefined,
          errorMessage: msg("Failed to load members."),
          emptyMessage: msg("No members match the current query."),
          enableRowSelection: true,
          enableMultiRowSelection: false,
          selectRowOnClick: true,
          rowSelection,
          onRowSelectionChange: changeSelection,
          columnVisibility,
          onColumnVisibilityChange: setColumnVisibility,
          columnOrder,
          onColumnOrderChange: setColumnOrder,
          pinColumnsOnNarrow: true,
        }}
        pagination={{
          total,
          selectedCount: selected ? 1 : 0,
          page: visiblePage,
          totalPages,
          pageSize,
          pageSizeOptions,
          onPageChange: setPage,
          onPageSizeChange: (value) => {
            setPageSize(value);
            setPage(1);
          },
        }}
      />
    </PageSheet>
  );
}
