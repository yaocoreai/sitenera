import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnOrderState, RowSelectionState, Updater, VisibilityState } from "@tanstack/react-table";
import { z } from "zod";

import { cmsApi } from "@admin/api/modules/cms";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { t, useLocale, msg } from "@admin/common/i18n";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { useCmsSite } from "@admin/features/cms/site/site-state";

import { siteFileContentFilters, siteFileFilterOptions, siteFileTypeLabels } from "../lib/site-file";
import { parseSiteFileSelectorRows, type SiteFileSelectorRow } from "../lib/site-file-selection";

const querySchema = z.object({
  keyword: z.string(),
  contentKind: z.enum(siteFileContentFilters),
});
type QueryValues = z.infer<typeof querySchema>;
const emptyFilters: QueryValues = { keyword: "", contentKind: "all" };
const pageSizeOptions = [10, 20, 50, 100];

function contentKindLabel(kind: string | null) {
  if (kind === "text" || kind === "asset" || kind === "url") return t(siteFileTypeLabels[kind]);
  return "";
}

function createColumns(hosts: ReadonlyMap<string, string>, siteWideLabel: string): AppTableColumnDef<SiteFileSelectorRow>[] {
  return [
    {
      id: "path",
      accessorFn: (row) => row.path,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Path")} />,
      meta: { label: "Path" },
      cell: ({ row }) => (
        <div className="min-w-40">
          <div className="font-mono text-sm">{row.original.path}</div>
          <div className="text-xs text-muted-foreground">{contentKindLabel(row.original.contentKind)}</div>
        </div>
      ),
    },
    {
      id: "contentType",
      accessorFn: (row) => row.contentType ?? "",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Content type")} />,
      meta: { label: "Content type" },
      cell: ({ row }) => row.original.contentType
        ? <span className="font-mono text-sm">{row.original.contentType}</span>
        : <span className="text-muted-foreground">—</span>,
    },
    {
      id: "domain",
      accessorFn: (row) => row.domainId ? hosts.get(row.domainId) ?? row.domainId : siteWideLabel,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Domain")} />,
      meta: { label: "Domain" },
      cell: ({ row }) => (
        <div className="text-sm">
          {row.original.domainId ? hosts.get(row.original.domainId) ?? row.original.domainId : siteWideLabel}
        </div>
      ),
    },
  ];
}

export function SiteFileSelectorSheet({
  open,
  onOpenChange,
  siteId,
  selectedId,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  selectedId?: string;
  onSelect: (file: SiteFileSelectorRow) => void;
}) {
  useLocale();
  const { activeSite } = useCmsSite();
  const hosts = useMemo(
    () => new Map((activeSite?.id === siteId ? activeSite.domains : []).map((domain) => [domain.id, domain.host])),
    [activeSite, siteId],
  );
  const [filters, setFilters] = useState<QueryValues>(emptyFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]!);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [selected, setSelected] = useState<SiteFileSelectorRow>();
  const seeded = useRef(false);
  const list = useQuery({
    queryKey: ["cms", "files", siteId],
    queryFn: () => cmsApi.file.list({ siteId }),
    enabled: open && Boolean(siteId),
  });
  const available = useMemo(() => parseSiteFileSelectorRows(list.data), [list.data]);
  const keyword = filters.keyword.trim().toLowerCase();
  const siteWideLabel = t("All site domains");
  const filtered = useMemo(
    () => available.filter((file) => {
      if (filters.contentKind !== "all" && file.contentKind !== filters.contentKind) return false;
      if (!keyword) return true;
      const host = file.domainId ? hosts.get(file.domainId) ?? file.domainId : siteWideLabel;
      return [file.path, file.contentType ?? "", host].some((value) => value.toLowerCase().includes(keyword));
    }),
    [available, filters.contentKind, hosts, keyword, siteWideLabel],
  );
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = Math.min(page, totalPages);
  const rows = filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);
  const columns = useMemo(() => createColumns(hosts, siteWideLabel), [hosts, siteWideLabel]);
  const queryFields = useMemo<FormFieldSchema<QueryValues>[]>(() => [
    { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Path or domain") },
    { name: "contentKind", label: msg("Content"), type: "select", options: siteFileFilterOptions },
  ], []);
  const filterCount = [keyword, filters.contentKind === "all" ? "" : filters.contentKind].filter(Boolean).length;
  const rowSelection = useMemo<RowSelectionState>(
    () => selected ? { [selected.id]: true } : {},
    [selected],
  );
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  useEffect(() => {
    if (seeded.current || !list.isSuccess) return;
    seeded.current = true;
    const current = selectedId ? available.find((file) => file.id === selectedId) : undefined;
    if (current) setSelected(current);
  }, [available, list.isSuccess, selectedId]);
  useEffect(() => {
    if (!list.isSuccess || !selected || filtered.some((file) => file.id === selected.id)) return;
    setSelected(undefined);
  }, [filtered, list.isSuccess, selected]);

  const changeSelection = (updater: Updater<RowSelectionState>) => {
    const nextRows = typeof updater === "function" ? updater(rowSelection) : updater;
    const id = Object.keys(nextRows).find((item) => nextRows[item] && item !== selected?.id) ?? Object.keys(nextRows).find((item) => nextRows[item]);
    setSelected(id ? available.find((file) => file.id === id) : undefined);
  };

  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => selected && selected.id !== selectedId ? "unsaved_form_draft" : undefined }}
      onOpenChange={onOpenChange}
      size="browser"
      title={t("Select a site file")}
      description={t("Choose a site file for the current site.")}
      bodyClassName="flex flex-col gap-4 px-4"
      footerClassName="justify-end"
      footer={(
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}</Button>
          <Button
            type="button"
            disabled={!selected}
            onClick={() => {
              if (!selected) return;
              onSelect(selected);
              onOpenChange(false);
            }}
          >
            {t("Confirm selection")}
          </Button>
        </>
      )}
    >
      <AppDataView<QueryValues, SiteFileSelectorRow>
        className="min-w-0"
        initialFilterVisible={false}
        filterForm={{
          urlQuery: false,
          schema: querySchema,
          defaultValues: filters,
          fields: queryFields,
          layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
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
          filterCount,
          right: (
            <AppDataViewOptions<SiteFileSelectorRow>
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
          errorMessage: msg("Failed to load site files."),
          emptyMessage: msg("No site files match the current query."),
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
