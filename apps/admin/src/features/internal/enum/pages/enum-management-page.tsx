import { useMemo, useRef, useState } from "react";
import type { ColumnOrderState, ExpandedState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { createEnumColumns } from "../components/enum-columns";
import { ENUM_MENU_NODE_KEY, type EnumNode } from "../lib/enum";
import { enumApi } from "@admin/api/modules/enum";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const querySchema = z.object({
  key: z.string().max(64, msg("Catalog key filters are at most 64 characters")),
  visibility: z.enum(["", "private", "public"]),
});
type QueryValues = z.infer<typeof querySchema>;
const defaults: QueryValues = { key: "", visibility: "" };
const stats = [
  { key: "catalogs", label: msg("Catalogs") },
  { key: "private", label: msg("Private") },
  { key: "public", label: msg("Public") },
  { key: "items", label: msg("Items") },
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
] as const;

function requestError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

export default function EnumManagementPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [filters, setFilters] = useState(defaults);
  const [childrenById, setChildrenById] = useState<Readonly<Record<string, readonly EnumNode[]>>>({});
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const key = filters.key.trim();
  const visibility = filters.visibility || undefined;
  const overviewQuery = useQuery({
    queryKey: ["internal", "enum", "overview"],
    queryFn: enumApi.overview,
  });
  useReportAgent({
    id: "enum-overview", title: "Enum catalog counts", source: overviewQuery.data,
    status: reportQueryStatus(overviewQuery),
    refreshing: overviewQuery.isFetching,
    notes: ["Counts cover every catalog and item in the current Service. The table filters do not change these totals."],
    metrics: stats.map(({ key, label }) => ({ id: key, label, unit: { kind: "count" } })),
    summary: overviewQuery.data ?? {},
    datasets: [],
  });
  const catalogs = useQuery({
    queryKey: ["internal", "enum-catalogs", key, visibility, page, pageSize],
    queryFn: () => enumApi.list({
      page,
      pageSize,
      ...(key ? { key } : {}),
      ...(visibility ? { visibility } : {}),
    }),
  });
  const catalogNodes: EnumNode[] = (catalogs.data?.items ?? []).map((catalog) => ({
    id: `catalog:${catalog.key}`,
    kind: "catalog",
    key: catalog.key,
    label: catalog.key,
    visibility: catalog.visibility,
    revision: catalog.revision,
    hasChildren: true,
  }));
  const catalogStampRef = useRef(catalogs.dataUpdatedAt);
  catalogStampRef.current = catalogs.dataUpdatedAt;
  const [catalogStamp, setCatalogStamp] = useState(catalogs.dataUpdatedAt);
  if (catalogStamp !== catalogs.dataUpdatedAt) {
    setCatalogStamp(catalogs.dataUpdatedAt);
    setChildrenById({});
    setExpanded({});
  }
  const rows = attachEnumChildren(catalogNodes, childrenById);
  const columns = useMemo(() => createEnumColumns(), []);
  const fields = useMemo<FormFieldSchema<QueryValues>[]>(
    () => [
      { name: "key", label: msg("Catalog key"), type: "input", placeholder: msg("All catalog keys") },
      {
        name: "visibility",
        label: "Visibility",
        type: "select",
        options: [
          { label: msg("All"), value: "" },
          { label: msg("Private"), value: "private" },
          { label: msg("Public"), value: "public" },
        ],
      },
    ],
    [],
  );
  const loadChildren = async (node: EnumNode) => {
    const stamp = catalogStampRef.current;
    let response;
    try {
      const parent = node.kind === "item" && node.code ? { key: node.key, code: node.code } : undefined;
      response = await enumApi.items({
        key: node.key,
        ...(parent ? { parentKey: parent.key, parentCode: parent.code } : { rootsOnly: true }),
      });
    } catch (error: unknown) {
      if (stamp !== catalogStampRef.current) throw error;
      toast.error(requestError(error, msg("Failed to load enum items")));
      throw error;
    }
    if (stamp !== catalogStampRef.current) throw new Error(msg("Enum tree changed"));
    const children: EnumNode[] = response.items.map((item) => ({
      id: `item:${item.key}:${item.code}`,
      kind: "item",
      key: item.key,
      code: item.code,
      label: item.label,
      hasChildren: item.hasChildren === true,
    }));
    setChildrenById((current) => {
      if (stamp !== catalogStampRef.current) return current;
      return { ...current, [node.id]: children };
    });
  };

  return (
    <AccessPageGuard nodeKey={ENUM_MENU_NODE_KEY}>
      <div className="flex flex-col gap-5">
        <PageHeader
          title={t("Enum management")}
          description={t("Enum catalogs. Counts cover every catalog and item. Expand a catalog to load its items.")}
        />
        {overviewQuery.isError ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Enum counts unavailable")}</AlertTitle>
            <AlertDescription>{requestError(overviewQuery.error, msg("Failed to load enum counts."))}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex min-w-0 gap-3 overflow-x-auto">
          {stats.map(({ key, label }) => (
            <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
              <CardHeader className="px-4">
                <CardTitle className="text-xs font-medium text-muted-foreground">{t(label)}</CardTitle>
              </CardHeader>
              <CardContent className="px-4 text-xl font-semibold tabular-nums">
                {overviewQuery.data ? formatCompactCount(overviewQuery.data[key]) : "—"}
              </CardContent>
            </Card>
          ))}
        </div>
        <AppDataView<QueryValues, EnumNode>
          filterForm={{
            schema: querySchema,
            defaultValues: filters,
            fields,
            layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
            onSubmit: async (values) => {
              setExpanded({});
              setFilters(values);
              setPage(1);
            },
            onReset: () => {
              setExpanded({});
              setFilters(defaults);
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: [key, visibility].filter(Boolean).length,
            right: (
              <AppDataViewOptions<EnumNode>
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
            getRowId: (node) => node.id,
            tree: {
              getSubRows: (node) => (node.children ? [...node.children] : undefined),
              getRowCanExpand: (node) => node.hasChildren,
              expanded,
              onExpandedChange: setExpanded,
              onLoadChildren: loadChildren,
              shouldLoadChildren: (node) => node.hasChildren && node.children === undefined,
            },
            emptyMessage: msg("No enum catalogs"),
            isLoading: catalogs.isLoading,
            isError: catalogs.isError && catalogs.data === undefined,
            errorMessage: requestError(catalogs.error, msg("Failed to load enum catalogs.")),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
          pagination={{
            total: catalogs.data?.total ?? 0,
            page,
            totalPages: Math.max(1, Math.ceil((catalogs.data?.total ?? 0) / pageSize)),
            pageSize,
            pageSizeOptions: [10, 20, 50, 100],
            onPageChange: (next) => {
              setExpanded({});
              setPage(next);
            },
            onPageSizeChange: (next) => {
              setExpanded({});
              setPageSize(next);
              setPage(1);
            },
          }}
        />
      </div>
    </AccessPageGuard>
  );
}

function attachEnumChildren(
  nodes: readonly EnumNode[],
  childrenById: Readonly<Record<string, readonly EnumNode[]>>,
): EnumNode[] {
  return nodes.map((node) => {
    const loaded = childrenById[node.id];
    if (!loaded) return node;
    const children = attachEnumChildren(loaded, childrenById);
    return { ...node, children, hasChildren: children.length > 0 };
  });
}
