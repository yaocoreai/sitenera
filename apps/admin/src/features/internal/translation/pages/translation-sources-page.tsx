import { useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { z } from "zod";

import { translationLocaleLabel } from "@admin/api/modules/translation-locale-label";
import {
  translationApi,
  type TranslationLocaleStatus,
  type TranslationSourceProgress,
} from "@admin/api/modules/translation";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { t, msg } from "@admin/common/i18n";
import { TRANSLATION_SOURCES_MENU_NODE_KEY } from "../lib/translation";

const statuses = ["all", "translated", "expired", "untranslated"] as const;

const filterSchema = z.object({
  groupKey: z.string(),
  status: z.enum(statuses),
});
type FilterValues = z.infer<typeof filterSchema>;

const filterFields: FormFieldSchema<FilterValues>[] = [
  { name: "groupKey", label: "Group", type: "input", placeholder: "site" },
  {
    name: "status",
    label: "Status",
    type: "select",
    options: [
      { label: msg("Any status"), value: "all" },
      { label: msg("Translated"), value: "translated" },
      { label: msg("Expired"), value: "expired" },
      { label: msg("Untranslated"), value: "untranslated" },
    ],
  },
];

function requestError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

export default function TranslationSourcesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const groupKey = searchParams.get("groupKey") ?? "";
  const statusValue = searchParams.get("status") ?? "all";
  const status = statuses.includes(statusValue as (typeof statuses)[number]) ? statusValue : "all";
  const filters: FilterValues = { groupKey, status: status as FilterValues["status"] };
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const filterKey = `${groupKey}\n${status}`;
  const [seenFilter, setSeenFilter] = useState(filterKey);
  const filtersChanged = seenFilter !== filterKey;
  if (filtersChanged) {
    setSeenFilter(filterKey);
    setPage(1);
  }
  const activePage = filtersChanged ? 1 : page;
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const query = useQuery({
    queryKey: ["internal", "translation", "sources", groupKey, status, activePage, pageSize],
    queryFn: () => translationApi.sources({
      page: activePage,
      pageSize,
      ...(groupKey ? { groupKey } : {}),
      ...(status !== "all" ? { status: status as TranslationLocaleStatus } : {}),
    }),
  });
  const columns = useMemo<AppTableColumnDef<TranslationSourceProgress>[]>(() => [
    {
      accessorKey: "key",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Key")} />,
      meta: { label: "Key" },
      cell: ({ row }) => (
        <span className="block max-w-md truncate font-mono text-xs" title={row.original.key}>
          {row.original.key}
        </span>
      ),
    },
    {
      accessorKey: "groupKey",
      header: "Group",
      meta: { label: "Group" },
    },
    {
      accessorKey: "sourceLocale",
      header: "Source locale",
      meta: { label: "Source locale" },
    },
    {
      id: "progress",
      header: msg("Translated / targets"),
      meta: { label: msg("Translated / targets") },
      cell: ({ row }) => `${row.original.translated}/${row.original.targets}`,
    },
    {
      accessorKey: "expired",
      header: msg("Expired"),
      meta: { label: msg("Expired") },
    },
    {
      accessorKey: "untranslated",
      header: msg("Untranslated"),
      meta: { label: msg("Untranslated") },
    },
  ], []);
  const total = query.data?.total ?? 0;
  return (
    <AccessPageGuard nodeKey={TRANSLATION_SOURCES_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Sources")}
          description={t("One row per registered source, with translated, expired, and untranslated counts.")}
        />
        <AppDataView<FilterValues, TranslationSourceProgress>
          key={`${groupKey}:${status}`}
          initialFilterVisible={Boolean(groupKey) || status !== "all"}
          filterForm={{
            urlQuery: false,
            schema: filterSchema,
            defaultValues: filters,
            fields: filterFields,
            layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
            onSubmit: async (values) => {
              const updated = new URLSearchParams(searchParams);
              if (values.groupKey.trim()) updated.set("groupKey", values.groupKey.trim());
              else updated.delete("groupKey");
              if (values.status !== "all") updated.set("status", values.status);
              else updated.delete("status");
              setSearchParams(updated, { replace: true });
              setPage(1);
            },
            onReset: () => {
              const updated = new URLSearchParams(searchParams);
              updated.delete("groupKey");
              updated.delete("status");
              setSearchParams(updated, { replace: true });
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: [groupKey, status === "all" ? "" : status].filter(Boolean).length,
            right: (
              <AppDataViewOptions<TranslationSourceProgress>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: query.data?.items ?? [],
            columns,
            getRowId: (row) => row.key,
            expandable: {
              renderExpandedContent: (row) => <SourceLocales sourceKey={row.key} />,
            },
            emptyMessage: msg("No translation sources"),
            isLoading: query.isLoading,
            isError: query.isError && query.data === undefined,
            errorMessage: requestError(query.error, msg("Failed to load translation sources.")),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
          pagination={{
            total,
            page: activePage,
            totalPages: Math.max(1, query.data?.pageCount ?? Math.ceil(total / pageSize)),
            pageSize,
            pageSizeOptions: [10, 20, 50, 100],
            onPageChange: setPage,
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

function SourceLocales({ sourceKey }: { sourceKey: string }) {
  const query = useQuery({
    queryKey: ["internal", "translation", "source", sourceKey],
    queryFn: () => translationApi.readSource(sourceKey),
  });
  if (query.isPending) return <p className="text-sm text-muted-foreground">{t("Reading target locales…")}</p>;
  if (query.isError) {
    return <p className="text-sm text-destructive">{requestError(query.error, msg("Failed to read the source."))}</p>;
  }
  const locales = query.data?.locales ?? [];
  const context = query.data?.context;
  return (
    <div className="flex flex-col gap-2">
      {context && (
        <p className="text-xs text-muted-foreground">
          <span className="font-medium">{t("Context")}:</span> {context}
        </p>
      )}
      {!locales.length
        ? <p className="text-sm text-muted-foreground">{t("This group has no target locales.")}</p>
        : (
          <ul className="flex flex-col gap-1 text-sm">
            {locales.map((locale) => (
              <li key={locale.locale} className="flex items-center justify-between gap-4">
                <span className="font-mono text-xs">{locale.locale}</span>
                <span className="text-muted-foreground">{t(translationLocaleLabel(locale.status))}</span>
              </li>
            ))}
          </ul>
        )
      }
    </div>
  );
}
