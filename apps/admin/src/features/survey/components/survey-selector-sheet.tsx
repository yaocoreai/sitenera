import { t, msg } from "@admin/common/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnOrderState, RowSelectionState, Updater, VisibilityState } from "@tanstack/react-table";
import { z } from "zod";
import { ResourcePickerAgent, type PickerGuard, type PickerState } from "@admin/common/agent/picker";
import { definePageAction } from "@admin/common/agent/runtime";

import { surveyApi } from "@admin/api/modules/survey";
import { surveyKind, surveyKindFact, surveyKinds, type SurveyKind } from "../types/survey-kind.ts";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { PageSheet } from "@admin/common/shell/page-sheet";

export type SurveySelectorRow = {
  id: string;
  key: string;
  remark: string;
  kind: SurveyKind;
  status: string;
};

const querySchema = z.object({
  keyword: z.string(),
  kind: z.union([z.literal(""), z.enum(surveyKinds)]),
});
type QueryValues = z.infer<typeof querySchema>;
const emptyFilters: QueryValues = { keyword: "", kind: "" };
const pageSizeOptions = [10, 20, 50, 100];

function surveyKindLabel(kind: SurveyKind) {
  return t(surveyKindFact(kind).label);
}

function asRows(value: unknown): SurveySelectorRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id || typeof row.key !== "string" || !row.key) return [];
    const kind = surveyKind(row.kind);
    if (!kind || row.status !== "published") return [];
    return [{
      id: row.id,
      key: row.key,
      remark: typeof row.remark === "string" && row.remark.trim() ? row.remark : row.key,
      kind,
      status: "published",
    }];
  });
}

function createSurveySelectorColumns(): AppTableColumnDef<SurveySelectorRow>[] {
  return [
    {
      id: "remark",
      accessorFn: (row) => row.remark,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Remark")} />,
      meta: { label: "Remark" },
      cell: ({ row }) => (
        <div className="min-w-40">
          <div className="font-medium">{row.original.remark}</div>
          <div className="font-mono text-xs text-muted-foreground">{row.original.key}</div>
        </div>
      ),
    },
    {
      id: "kind",
      accessorFn: (row) => row.kind,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Type")} />,
      meta: { label: "Type" },
      cell: ({ row }) => surveyKindLabel(row.original.kind),
    },
    {
      id: "status",
      accessorFn: (row) => row.status,
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Status")} />,
      meta: { label: "Status" },
      cell: ({ row }) => (
        <Badge variant="default">
          {t(
            row.original.status === "published"
              ? "Published"
              : row.original.status === "draft"
                ? "Draft"
                : row.original.status === "closed"
                  ? "Closed"
                  : row.original.status,
          )}
        </Badge>
      ),
    },
  ];
}

export function SurveySelectorSheet({
  open,
  onOpenChange,
  siteId,
  kind,
  multiple = false,
  maximum = Infinity,
  selectedIds = [],
  onSelect,
  agent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  kind?: SurveyKind;
  multiple?: boolean;
  maximum?: number;
  selectedIds?: readonly string[];
  onSelect: (items: SurveySelectorRow[]) => boolean | void;
  agent?: { field: string; current: PickerGuard; readBackControl?: PickerState["readBackControl"] };
}) {
  const [filters, setFilters] = useState<QueryValues>(emptyFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]!);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [selected, setSelected] = useState<Map<string, SurveySelectorRow>>(() => new Map());
  const seeded = useRef(false);
  const list = useQuery({
    queryKey: ["cms-survey-selector", siteId, kind ?? "all"],
    queryFn: () => surveyApi.definition.list({
      siteId,
      ...(kind ? { kind } : {}),
    }),
    enabled: open && Boolean(siteId),
  });
  const published = useMemo(() => asRows(list.data), [list.data]);
  const eligibleById = useMemo(() => new Map(published.filter((item) => !kind || item.kind === kind)
    .map((item) => [item.id, item])), [kind, published]);
  const keyword = filters.keyword.trim().toLowerCase();
  const kindFilter = kind ?? (filters.kind || undefined);
  const filtered = useMemo(
    () => published.filter((item) => {
      if (kindFilter && item.kind !== kindFilter) return false;
      if (!keyword) return true;
      return item.remark.toLowerCase().includes(keyword) || item.key.toLowerCase().includes(keyword);
    }),
    [keyword, kindFilter, published],
  );
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = Math.min(page, totalPages);
  const rows = filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);
  const columns = useMemo(() => createSurveySelectorColumns(), []);
  const queryFields = useMemo<FormFieldSchema<QueryValues>[]>(() => {
    const fields: FormFieldSchema<QueryValues>[] = [
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Remark or key") },
    ];
    if (!kind) {
      fields.push({
        name: "kind",
        label: "Type",
        type: "select",
        options: [
          { label: msg("All types"), value: "" },
          { label: msg("Collection"), value: "collection" },
          { label: "Survey", value: "survey" },
        ],
      });
    }
    return fields;
  }, [kind]);
  const filterCount = [keyword, kind ? "" : filters.kind].filter(Boolean).length;
  const rowSelection = useMemo<RowSelectionState>(
    () => Object.fromEntries([...selected.keys()].map((id) => [id, true])),
    [selected],
  );
  const noun = kind === "collection" ? msg("Collection") : "Survey";
  const plural = kind === "collection" ? "collections" : "surveys";
  const title = multiple
    ? t("Select {label}", { label: t(plural) })
    : t("Select {label}", { label: t(noun) });
  const description = multiple
    ? t("Choose published {kind} for the current site. The field stores references.", { kind: t(plural) })
    : t("Choose a published {noun} for the current site. The field stores a reference.", { noun: t(noun) });
  const seedId = selectedIds[0];
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  useEffect(() => {
    if (seeded.current || !list.isSuccess || multiple) return;
    seeded.current = true;
    const row = seedId ? eligibleById.get(seedId) : undefined;
    if (row) setSelected(new Map([[row.id, row]]));
  }, [list.isSuccess, multiple, eligibleById, seedId]);
  useEffect(() => {
    if (!list.isSuccess) return;
    setSelected((current) => {
      let changed = false;
      const next = new Map<string, SurveySelectorRow>();
      for (const [id, row] of current) {
        if (eligibleById.has(id)) next.set(id, row);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [eligibleById, list.isSuccess]);

  const changeSelection = (updater: Updater<RowSelectionState>) => {
    const nextRows = typeof updater === "function" ? updater(rowSelection) : updater;
    const ids = Object.keys(nextRows).filter((id) => nextRows[id]);
    if (!multiple) {
      const id = ids.find((item) => !selected.has(item)) ?? ids[0];
      const row = id ? eligibleById.get(id) : undefined;
      setSelected(row ? new Map([[row.id, row]]) : new Map());
      return;
    }
    if (ids.length > maximum) return;
    const next = new Map<string, SurveySelectorRow>();
    for (const id of ids) {
      const row = eligibleById.get(id);
      if (row) next.set(id, row);
    }
    setSelected(next);
  };
  const selectedRows = [...selected.keys()].flatMap((id) => {
    const row = eligibleById.get(id);
    return row ? [row] : [];
  });
  const applySelection = () => {
    if (!list.isSuccess || selectedRows.length === 0 || selectedRows.length > (multiple ? maximum : 1) ||
      onSelect(selectedRows) === false) return false;
    onOpenChange(false);
    return true;
  };
  const candidate = (row: SurveySelectorRow) => ({ id: row.id, label: `${row.remark} (${row.key})`, kind: row.kind });

  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => selected.size && (multiple || !seedId || !selected.has(seedId))
        ? "unsaved_form_draft" : undefined }}
      onOpenChange={onOpenChange}
      size="browser"
      title={title}
      description={description}
      bodyClassName="flex flex-col gap-4 px-4"
      footerClassName="justify-end"
      footer={(
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}</Button>
          <Button
            type="button"
            disabled={selectedRows.length === 0 || !list.isSuccess}
            onClick={applySelection}
          >
            {selected.size
              ? t("Confirm selection ({count})", { count: selected.size })
              : t("Confirm selection")}
          </Button>
        </>
      )}
    >
      {agent ? <ResourcePickerAgent
        kind="survey" target={{ siteId, field: agent.field, kind: kindFilter ?? null, page: visiblePage, totalPages, keyword }}
        status={list.isError ? "error" : list.isSuccess ? "ready" : "loading"}
        scope="picker" multiple={multiple} maximum={maximum}
        candidates={rows.map(candidate)} selected={selectedRows.map(candidate)}
        current={agent.current}
        readBackControl={agent.readBackControl}
        pagination={{ page: visiblePage, totalPages, changePage: setPage }}
        setSelection={(ids) => changeSelection(Object.fromEntries(ids.map((id) => [id, true])))}
        apply={applySelection} cancel={() => onOpenChange(false)}
        browse={{
          search: definePageAction({
            interfaceOnly: true, description: "Search published items in this survey picker by remark or key, keeping existing eligible selections.",
            input: z.strictObject({ keyword: z.string().trim().max(200) }),
            run: ({ keyword: next }) => { setFilters({ ...filters, keyword: next }); setPage(1); return { status: "ok" }; },
          }),
        }}
      /> : null}
      <AppDataView<QueryValues, SurveySelectorRow>
        className="min-w-0"
        initialFilterVisible={false}
        filterForm={{
          urlQuery: false,
          schema: querySchema,
          defaultValues: filters,
          fields: queryFields,
          layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
          onSubmit: async (values) => {
            setFilters(kind ? { ...values, kind: "" } : values);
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
            <AppDataViewOptions<SurveySelectorRow>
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
          errorMessage: msg("Failed to load surveys."),
          emptyMessage: siteId ? msg("No published surveys match the current query.") : "Site could not be loaded",
          enableRowSelection: true,
          enableMultiRowSelection: multiple,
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
          selectedCount: selected.size,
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
