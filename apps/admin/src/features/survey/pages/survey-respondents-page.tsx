import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { z } from "zod";

import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { usePathname, useRouter, useSearchParams } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { SURVEY_RESPONDENTS_MENU_NODE_KEY, surveyPageSizeOptions, toErrorMessage } from "../lib/survey";
import { useSurveyApi } from "../hooks/use-survey-api";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";
import { surveyListedRespondentKinds } from "../types/survey-record.ts";

type SurveyRef = { id?: string; remark?: string; submissions?: number };

type RespondentRow = {
  id: string;
  kind: string;
  accountId: string;
  submissions: number;
  surveys: SurveyRef[];
};

const filterSchema = z.object({
  keyword: z.string(),
  kind: z.union([z.literal(""), z.enum(surveyListedRespondentKinds)]),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { keyword: "", kind: "" };

export default function SurveyRespondentsPage() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedKeyword = searchParams.get("keyword") ?? "";
  const requestedSurveyId = searchParams.get("surveyId") ?? "";
  const surveyApi = useSurveyApi(useCmsSite());
  const { isLoading, error } = surveyApi;
  const [filters, setFilters] = useState<Filters>(() => ({ ...defaults, keyword: requestedKeyword }));
  const [appliedKeyword, setAppliedKeyword] = useState(requestedKeyword);
  const [surveyScope, setSurveyScope] = useState(requestedSurveyId);
  const [appliedSurveyId, setAppliedSurveyId] = useState(requestedSurveyId);
  const [page, setPage] = useState(1);
  if (appliedKeyword !== requestedKeyword || appliedSurveyId !== requestedSurveyId) {
    if (appliedKeyword !== requestedKeyword) {
      setAppliedKeyword(requestedKeyword);
      setFilters((current) => ({ ...current, keyword: requestedKeyword }));
    }
    if (appliedSurveyId !== requestedSurveyId) {
      setAppliedSurveyId(requestedSurveyId);
      setSurveyScope(requestedSurveyId);
    }
    setPage(1);
  }
  const [pageSize, setPageSize] = useState<number>(surveyPageSizeOptions[0]);
  const [visibility, setVisibility] = useState<VisibilityState>({});
  const [order, setOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    reset: resetSelection,
    retain,
    tableSelection,
  } = useAppDataBatch();
  const query = useQuery({
    queryKey: ["survey", "respondents", surveyApi.siteId],
    queryFn: () => surveyApi.listRespondents(),
    enabled: Boolean(surveyApi.siteId),
  });
  const keyword = filters.keyword.trim();
  const filtered = useMemo(() => {
    const items = ((query.data ?? []) as Omit<RespondentRow, "id">[]).map((item) => ({
      ...item,
      id: `${item.kind}:${item.accountId}`,
    }));
    return items.flatMap((item) => {
      if (filters.kind && item.kind !== filters.kind) return [];
      const surveys = surveyScope
        ? item.surveys.filter((form) => form.id === surveyScope)
        : item.surveys;
      if (surveyScope && surveys.length === 0) return [];
      if (keyword) {
        const needle = keyword.toLowerCase();
        const remarks = surveys.map((form) => form.remark).filter(Boolean).join(" ");
        if (!item.accountId.toLowerCase().includes(needle) && !remarks.toLowerCase().includes(needle)) return [];
      }
      const submissions = surveyScope
        ? surveys.reduce((sum, form) => sum + Number(form.submissions ?? 0), 0)
        : item.submissions;
      return [{ ...item, submissions, surveys }];
    });
  }, [filters.kind, keyword, query.data, surveyScope]);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );
  const selectedCount = rows.filter((row) => rowSelection[row.id]).length;
  useEffect(() => {
    resetSelection();
    setPage(1);
  }, [surveyApi.siteId, resetSelection]);
  useEffect(() => {
    if (!query.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [page, query.isSuccess, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const openSubmissions = useCallback((row: RespondentRow) => {
    const params = new URLSearchParams();
    params.set("accountId", row.accountId);
    if (row.kind === "member" || row.kind === "guest") params.set("kind", row.kind);
    if (surveyScope) params.set("surveyId", surveyScope);
    router.push(`/survey/submissions?${params.toString()}`);
  }, [router, surveyScope]);
  const columns = useMemo<AppTableColumnDef<RespondentRow>[]>(
    () => [
      {
        id: "kind",
        accessorFn: (row) => row.kind,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Identity")} />,
        cell: ({ row }) =>
          t(row.original.kind === "member" ? "Member" : "Guest"),
      },
      {
        id: "accountId",
        accessorFn: (row) => row.accountId,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Account")} />,
      },
      {
        id: "submissions",
        accessorFn: (row) => row.submissions,
        cell: ({ row }) => formatCompactCount(row.original.submissions),
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Submissions")} />,
      },
      {
        id: "surveys",
        accessorFn: (row) =>
          Array.isArray(row.surveys)
            ? row.surveys.map((item) => item.remark).filter(Boolean).join(", ")
            : "",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Surveys")} />,
      },
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        size: 72,
        meta: { pin: "right", label: "Actions" },
        cell: ({ row }) => (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <span className="sr-only">{t("Open respondent actions")}</span>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => openSubmissions(row.original)}>{t("View details")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ),
      },
    ],
    [openSubmissions],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Account or survey") },
      {
        name: "kind",
        label: "Identity",
        type: "select",
        options: [
          { label: msg("All identities"), value: "" },
          { label: msg("Members"), value: "member" },
          { label: msg("Guests"), value: "guest" },
        ],
      },
    ],
    [],
  );
  const scopedTitle = useMemo(() => {
    if (!surveyScope) return "";
    for (const item of (query.data ?? []) as { surveys?: SurveyRef[] }[]) {
      const remark = item.surveys?.find((form) => form.id === surveyScope)?.remark;
      if (remark) return remark;
    }
    return "";
  }, [query.data, surveyScope]);
  const filterCount = [keyword, filters.kind, surveyScope].filter(Boolean).length;
  function replaceQuery(next: { keyword?: string; surveyId?: string }) {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  }
  return (
    <AccessPageGuard nodeKey={SURVEY_RESPONDENTS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Respondents")}
          description={
            scopedTitle
              ? t("Identifiable responses for {scopedTitle}. Anonymous ones are omitted.", { scopedTitle: scopedTitle })
              : t("Identifiable member and guest responses. Anonymous ones are omitted.")
          }
        />
        {!surveyApi.siteId ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <AppDataView<Filters, RespondentRow>
            key={`${requestedSurveyId}\0${requestedKeyword}`}
            className="w-full min-w-0"
            filterForm={{
              urlQuery: false,
              schema: filterSchema,
              defaultValues: filters,
              fields: filterFields,
              layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
              onSubmit: async (values) => {
                setFilters(values);
                resetSelection();
                setPage(1);
                replaceQuery({ keyword: values.keyword.trim() });
              },
              onReset: () => {
                setFilters(defaults);
                setSurveyScope("");
                resetSelection();
                setPage(1);
                replaceQuery({ keyword: "", surveyId: "" });
              },
            }}
            toolbar={{
              showFilterToggle: true,
              filterCount,
              right: (
                <AppDataViewOptions
                  columns={columns}
                  columnVisibility={visibility}
                  columnOrder={order}
                  onColumnVisibilityChange={setVisibility}
                  onColumnOrderChange={setOrder}
                />
              ),
            }}
            table={{
              data: rows,
              columns,
              getRowId: (row) => row.id,
              emptyMessage: surveyScope ? msg("No identifiable respondents for this survey.") : msg("No identifiable respondents yet."),
              isLoading: query.isLoading,
              isError: query.isError && query.data === undefined,
              errorMessage: toErrorMessage(query.error, msg("Unable to load respondents.")),
              columnVisibility: visibility,
              onColumnVisibilityChange: setVisibility,
              columnOrder: order,
              onColumnOrderChange: setOrder,
              enableRowSelection: true,
              ...tableSelection,
            }}
            pagination={{
              total,
              selectedCount,
              page,
              totalPages,
              pageSize,
              pageSizeOptions: [...surveyPageSizeOptions],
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
        )}
      </div>
    </AccessPageGuard>
  );
}
