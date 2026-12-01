import { useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { createTranslationColumns } from "../components/translation-columns";
import { TranslationExpandedValue } from "../components/translation-value";
import {
  TRANSLATION_RESULTS_MENU_NODE_KEY,
  translationKeyPrefixPattern,
  type TranslationRecord,
} from "../lib/translation";
import { translationApi } from "@admin/api/modules/translation";
import { t, msg } from "@admin/common/i18n";


const querySchema = z.object({
  key: z.string().refine((value) => {
    const key = value.trim();
    return key.length <= 628 && !/[\0\r\n]/.test(key);
  }, msg("Use a key up to 628 characters")),
  keyPrefix: z.string().refine((value) => {
    const prefix = value.trim();
    return prefix.length === 0 || (prefix.length <= 628 && translationKeyPrefixPattern.test(prefix));
  }, msg("Use a lowercase prefix such as cms.site.")),
  locale: z.string().refine((value) => value.trim().length <= 32, msg("Use a locale up to 32 characters")),
});
type QueryValues = z.infer<typeof querySchema>;
const defaults: QueryValues = { key: "", keyPrefix: "", locale: "" };

function requestError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

export default function TranslationResultsPage() {
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const key = filters.key.trim();
  const keyPrefix = filters.keyPrefix.trim();
  const locale = filters.locale.trim();
  const recordsQuery = useQuery({
    queryKey: ["internal", "translation", key, keyPrefix, locale, page, pageSize],
    queryFn: () => translationApi.list({
      page,
      pageSize,
      ...(key ? { key } : {}),
      ...(keyPrefix ? { keyPrefix } : {}),
      ...(locale ? { locale } : {}),
    }),
  });
  const columns = useMemo(() => createTranslationColumns(), []);
  const fields = useMemo<FormFieldSchema<QueryValues>[]>(
    () => [
      { name: "key", label: "Key", type: "input", placeholder: msg("Exact key") },
      { name: "keyPrefix", label: msg("Key prefix"), type: "input", placeholder: "cms.site." },
      { name: "locale", label: "Locale", type: "input", placeholder: "zh-CN" },
    ],
    [],
  );
  const total = recordsQuery.data?.total ?? 0;
  return (
    <AccessPageGuard nodeKey={TRANSLATION_RESULTS_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Results")}
          description={t("Records by exact key, prefix, and locale. Expand a row for the value, version, and origin.")}
        />
        <AppDataView<QueryValues, TranslationRecord>
          filterForm={{
            schema: querySchema,
            defaultValues: filters,
            fields,
            layout: { columns: { base: 1, md: 3 }, maxWidth: "full" },
            onSubmit: async (values) => {
              setFilters(values);
              setPage(1);
            },
            onReset: () => {
              setFilters(defaults);
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: [key, keyPrefix, locale].filter(Boolean).length,
            right: (
              <AppDataViewOptions<TranslationRecord>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: recordsQuery.data?.items ?? [],
            columns,
            getRowId: (record) => JSON.stringify([record.locale, record.key]),
            expandable: {
              renderExpandedContent: (record) => <TranslationExpandedValue record={record} />,
            },
            emptyMessage: msg("No translation records"),
            isLoading: recordsQuery.isLoading,
            isError: recordsQuery.isError && recordsQuery.data === undefined,
            errorMessage: requestError(recordsQuery.error, msg("Failed to load translation records.")),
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
