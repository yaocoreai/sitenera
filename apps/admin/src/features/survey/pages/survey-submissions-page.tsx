import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { usePathname, useRouter, useSearchParams } from "@admin/common/navigation";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { PageHeader } from "@admin/common/shell/page-header";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import { Textarea } from "@admin/common/ui/textarea";
import { useConfirm } from "@admin/common/ui/confirm-provider";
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
import {
  SURVEY_SUBMISSIONS_MENU_NODE_KEY,
  orderedSubmissionEntries,
  submissionDetailFields,
  submissionDetailItems,
  surveyMarkActions,
  surveyMarkFilterOptions,
  surveyMarkLabel,
  surveyRemarkFilterOptions,
  surveyRemarkFilters,
  surveyPageSizeOptions,
  toErrorMessage,
  type SurveyMark,
  type SurveySubmissionMarks,
} from "../lib/survey";
import { SurveyMarkBadge, surveyMarkMenuItems } from "../components/survey-mark";
import { listAfterRemarkSave, type RemarkListCache } from "../lib/submission-list";
import { SurveyMarkSummary } from "../components/survey-mark-summary";
import { useSurveyApi } from "../hooks/use-survey-api";
import { t, msg } from "@admin/common/i18n";
import { surveyListedRespondentKinds, surveyMarks } from "../types/survey-record.ts";

type AnswerField = { key: string; label: string };
const emptyAnswerFields: AnswerField[] = [];
const emptyRows: SubmissionRow[] = [];

type SubmissionRow = {
  id: string;
  reference: string;
  surveyId: string;
  surveyTitle: string;
  mark: SurveyMark;
  remark?: string;
  ownerType: string;
  ownerKey: string;
  pagePath?: string;
  locale?: string;
  createdAt: string;
  labels?: Record<string, { label?: string; options?: Record<string, string>; images?: Record<string, string> }>;
  values?: Record<string, unknown>;
  files?: SubmissionFile[];
};

type SubmissionFile = {
  id: string;
  fieldKey: string;
  contentType: string;
  logicalPath: string;
};

type RespondentKind = (typeof surveyListedRespondentKinds)[number];

const surveyFilterSchema = z.object({
  reference: z.literal("survey"),
  id: z.string().min(1),
}).nullable();
const filterSchema = z.object({
  keyword: z.string(),
  surveyId: surveyFilterSchema,
  accountId: z.string(),
  kind: z.union([z.literal(""), z.enum(surveyListedRespondentKinds)]),
  mark: z.union([z.literal(""), z.enum(surveyMarks)]),
  remark: z.union([z.literal(""), z.enum(surveyRemarkFilters)]),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { keyword: "", surveyId: null, accountId: "", kind: "", mark: "", remark: "" };

function surveyFilterValue(id: string): Filters["surveyId"] {
  return id ? { reference: "survey", id } : null;
}

function surveyFilterId(value: Filters["surveyId"]) {
  return value?.id ?? "";
}

function respondentKind(value: string): RespondentKind | "" {
  return (surveyListedRespondentKinds as readonly string[]).includes(value) ? value as RespondentKind : "";
}

function readRemarkFilter(value: string): Filters["remark"] {
  return surveyRemarkFilters.find((item) => item === value) ?? "";
}

export default function SurveySubmissionsPage() {
  const confirm = useConfirm();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedSurveyId = searchParams.get("surveyId") ?? "";
  const requestedKeyword = searchParams.get("keyword") ?? "";
  const requestedAccountId = searchParams.get("accountId") ?? "";
  const requestedKind = respondentKind(searchParams.get("kind") ?? "");
  const requestedRemark = readRemarkFilter(searchParams.get("remark") ?? "");
  const surveyApi = useSurveyApi(useCmsSite());
  const { isLoading, error } = surveyApi;
  const client = useQueryClient();
  const [filters, setFilters] = useState<Filters>(() => ({
    keyword: requestedKeyword,
    surveyId: surveyFilterValue(requestedSurveyId),
    accountId: requestedAccountId,
    kind: requestedKind,
    mark: "",
    remark: requestedRemark,
  }));
  const [appliedKeyword, setAppliedKeyword] = useState(requestedKeyword);
  const [appliedSurveyId, setAppliedSurveyId] = useState(requestedSurveyId);
  const [appliedAccountId, setAppliedAccountId] = useState(requestedAccountId);
  const [appliedKind, setAppliedKind] = useState(requestedKind);
  const [appliedRemark, setAppliedRemark] = useState(requestedRemark);
  const [surveyId, setSurveyId] = useState(requestedSurveyId);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(surveyPageSizeOptions[0]);
  const [detailRow, setDetailRow] = useState<SubmissionRow | null>(null);
  const [detailSiteId, setDetailSiteId] = useState(surveyApi.siteId);
  const detailDisplay = useRef<SubmissionRow | null>(null);
  const detailSiteChanged = detailSiteId !== surveyApi.siteId;
  if (detailSiteChanged) {
    setDetailSiteId(surveyApi.siteId);
    setDetailRow(null);
    detailDisplay.current = null;
  }
  const [remarkTarget, setRemarkTarget] = useState<SubmissionRow | null>(null);
  const [remarkDraft, setRemarkDraft] = useState("");
  const [remarkPending, setRemarkPending] = useState(false);
  const [visibility, setVisibility] = useState<VisibilityState>({});
  const [order, setOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    dropIds,
    retain,
    tableSelection,
    selection: batchSelection,
    run: runBatch,
  } = useAppDataBatch();
  if (
    appliedSurveyId !== requestedSurveyId
    || appliedKeyword !== requestedKeyword
    || appliedAccountId !== requestedAccountId
    || appliedKind !== requestedKind
    || appliedRemark !== requestedRemark
  ) {
    if (appliedSurveyId !== requestedSurveyId) {
      setAppliedSurveyId(requestedSurveyId);
      setSurveyId(requestedSurveyId);
      setFilters((current) => ({ ...current, surveyId: surveyFilterValue(requestedSurveyId) }));
    }
    if (appliedKeyword !== requestedKeyword) {
      setAppliedKeyword(requestedKeyword);
      setFilters((current) => ({ ...current, keyword: requestedKeyword }));
    }
    if (appliedAccountId !== requestedAccountId) {
      setAppliedAccountId(requestedAccountId);
      setFilters((current) => ({ ...current, accountId: requestedAccountId }));
    }
    if (appliedKind !== requestedKind) {
      setAppliedKind(requestedKind);
      setFilters((current) => ({ ...current, kind: requestedKind }));
    }
    if (appliedRemark !== requestedRemark) {
      setAppliedRemark(requestedRemark);
      setFilters((current) => ({ ...current, remark: requestedRemark }));
    }
    setPage(1);
    resetSelection();
  }
  const keyword = filters.keyword.trim();
  const accountId = filters.accountId.trim();
  const kind = filters.kind;
  const mark = filters.mark;
  const remarkFilter = filters.remark;
  const selectedSurvey = useQuery({
    queryKey: ["survey", "resolve", surveyApi.siteId, surveyId],
    queryFn: () => surveyApi.resolve([surveyId]),
    enabled: Boolean(surveyApi.siteId) && Boolean(surveyId),
  });
  const queryKey = ["survey", "submissions", surveyApi.siteId, surveyId, page, pageSize, keyword, mark, remarkFilter, accountId, kind] as const;
  const list = useQuery({
    queryKey,
    queryFn: () => surveyApi.listSubmissions({
      ...(surveyId ? { surveyId } : {}),
      page,
      pageSize,
      ...(keyword ? { keyword } : {}),
      ...(mark ? { mark } : {}),
      ...(remarkFilter ? { remark: remarkFilter } : {}),
      ...(accountId ? { accountId } : {}),
      ...(accountId && kind ? { kind } : {}),
    }),
    enabled: Boolean(surveyApi.siteId),
  });
  const rows = (list.data?.items ?? emptyRows) as SubmissionRow[];
  const shownDetail = detailSiteChanged || !detailRow ? null : (rows.find((row) => row.id === detailRow.id) ?? detailRow);
  if (shownDetail) detailDisplay.current = shownDetail;
  const sheetDetail = shownDetail ?? detailDisplay.current;
  const total = Number(list.data?.total ?? 0);
  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id]),
    [rowSelection, rows],
  );
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const markRows = useCallback((targets: readonly SubmissionRow[], next: SurveyMark) => {
    if (!surveyApi.siteId || !targets.length || batchLocked()) return;
    const siteId = surveyApi.siteId;
    const label = t(surveyMarkLabel(next));
    void runBatch({
      items: targets,
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: SubmissionRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await surveyApi.markSubmission({ id: row.id, mark: next });
        return row.id;
      },
      onSettled: async (markedIds, failure) => {
        if (markedIds.length) {
          toast.success(markedIds.length === 1
            ? t("Marked 1 submission as {label}", { label: label })
            : t("Marked {length} submissions as {label}", { length: markedIds.length, label: label }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to mark submission")));
        else if (!markedIds.length) toast.message(t("No submissions were marked"));
        try {
          await client.invalidateQueries({ queryKey: ["survey", "submissions", siteId] });
        } catch {
          // Marked rows stay selected until the list reloads.
        }
      },
    });
  }, [batchLocked, client, queryKey, runBatch, surveyApi]);
  const saveRemark = useCallback(async (row: SubmissionRow, remark: string) => {
    const siteId = surveyApi.siteId;
    if (!siteId) return;
    try {
      const saved = await surveyApi.remarkSubmission({ id: row.id, remark });
      const next = typeof saved?.remark === "string" ? saved.remark : remark;
      client.setQueryData<RemarkListCache<SubmissionRow>>(queryKey, (current) => listAfterRemarkSave(current, row, next, remarkFilter));
      toast.success(t("Remark saved"));
      try {
        await client.invalidateQueries({ queryKey: ["survey", "submissions", siteId] });
      } catch {
        // The saved remark stays in the current list until it reloads.
      }
    } catch (err) {
      toast.error(toErrorMessage(err, msg("Unable to save the remark")));
      throw err;
    }
  }, [client, queryKey, remarkFilter, surveyApi]);
  const openDetail = useCallback((row: SubmissionRow) => {
    if (batchLocked()) return;
    setDetailRow(row);
  }, [batchLocked]);
  const openRemark = useCallback((row: SubmissionRow) => {
    setRemarkDraft(row.remark ?? "");
    setRemarkTarget(row);
  }, []);
  const deleteRows = useCallback((targets: readonly SubmissionRow[]) => {
    if (!surveyApi.siteId || !targets.length || batchLocked()) return;
    const siteId = surveyApi.siteId;
    const count = targets.length;
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: count === 1 ? msg("Delete submission?") : msg("Delete selected submissions?"),
        description: count === 1
          ? msg("Delete this submission? Its answers are removed.")
          : t("Delete {count} submissions? Their answers are removed.", { count: count }),
        variant: "destructive",
        confirmText: "Delete",
      }),
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: SubmissionRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await surveyApi.deleteSubmission(row.id);
        return row.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropIds(removedIds);
          setDetailRow((current) => current && removedIds.includes(current.id) ? null : current);
          setRemarkTarget((current) => current && removedIds.includes(current.id) ? null : current);
          toast.success(removedIds.length === 1 ? t("Submission deleted") : t("Deleted {length} submissions", { length: removedIds.length }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to delete submission")));
        else if (!removedIds.length) toast.message(t("No submissions were deleted"));
        try {
          await client.invalidateQueries({ queryKey: ["survey", "submissions", siteId] });
        } catch {
          // Deleted submissions are already removed from the selection.
        }
      },
    });
  }, [batchLocked, client, confirm, dropIds, queryKey, runBatch, surveyApi]);
  const loadedAnswerFields = surveyId && Array.isArray(list.data?.fields) && list.data.fields.length
    ? list.data.fields as AnswerField[]
    : undefined;
  const answerFieldCache = useRef<{ surveyId: string; fields: AnswerField[] } | null>(null);
  if (loadedAnswerFields) answerFieldCache.current = { surveyId, fields: loadedAnswerFields };
  const answerFields = surveyId && answerFieldCache.current?.surveyId === surveyId
    ? answerFieldCache.current.fields
    : emptyAnswerFields;
  const columns = useMemo<AppTableColumnDef<SubmissionRow>[]>(
    () => [
      {
        id: "submission",
        accessorFn: (row) => `${row.surveyTitle} ${row.reference} ${ownerLabel(row.ownerType)}`,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Submission")} />,
        meta: { label: "Submission", className: "align-top" },
        cell: ({ row }) => (
          <div className="grid min-w-40 gap-0.5">
            <div className="break-words font-medium">{row.original.surveyTitle}</div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
              <span className="font-mono">{row.original.reference}</span>
              <span className="text-muted-foreground">· {t(ownerLabel(row.original.ownerType))}</span>
            </div>
          </div>
        ),
      },
      ...contentColumns(surveyId, answerFields),
      {
        id: "pagePath",
        accessorFn: (row) => row.pagePath ?? "",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Path")} />,
        meta: { label: "Path", className: "align-top" },
        cell: ({ row }) => {
          const path = row.original.pagePath?.trim() ?? "";
          if (!path) return <span className="text-muted-foreground">—</span>;
          return <div className="max-w-xs break-all font-mono text-xs" title={path}>{path}</div>;
        },
      },
      {
        id: "locale",
        accessorFn: (row) => row.locale ?? "",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Language")} />,
        meta: { label: "Language", className: "align-top" },
        cell: ({ row }) => row.original.locale?.trim() || "—",
      },
      {
        id: "mark",
        accessorFn: (row) => row.mark,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Mark")} />,
        meta: { label: "Mark" },
        cell: ({ row }) => <SurveyMarkBadge mark={row.original.mark} />,
      },
      {
        id: "remark",
        accessorFn: (row) => row.remark ?? "",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Remark")} />,
        meta: { label: "Remark", className: "align-top" },
        cell: ({ row }) => {
          const remark = row.original.remark?.trim() ?? "";
          if (!remark) return <span className="text-muted-foreground">—</span>;
          return <div className="max-w-xs whitespace-pre-wrap break-words">{remark}</div>;
        },
      },
      {
        id: "createdAt",
        accessorFn: (row) => row.createdAt,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Submitted")} />,
        meta: { label: "Submitted" },
        cell: ({ row }) => format(new Date(row.original.createdAt), "yyyy-MM-dd HH:mm"),
      },
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        size: 72,
        meta: { pin: "right", label: "Actions" },
        cell: ({ row }) => (
          <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="h-8 w-8 p-0" disabled={batchPending}>
                  <span className="sr-only">{t("Open submission actions")}</span>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => openDetail(row.original)}>{t("View details")}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => openRemark(row.original)}>{t("Remark")}</DropdownMenuItem>
                {surveyMarkMenuItems({ mark: row.original.mark, onMark: (next) => markRows([row.original], next) })}
                <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => deleteRows([row.original])}>
                  {t("Delete")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [answerFields, batchPending, deleteRows, markRows, openDetail, openRemark, surveyId],
  );
  const title = selectedSurvey.data?.find((form) => form.id === surveyId)?.remark ?? "";
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "mark", label: "Mark", type: "select", options: surveyMarkFilterOptions() },
      { name: "remark", label: "Remark", type: "select", options: surveyRemarkFilterOptions() },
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
      { name: "accountId", label: "Account", type: "input", placeholder: msg("Account id") },
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Reference, answer, or remark") },
      {
        name: "surveyId",
        label: "Survey",
        type: "cms-survey",
        placeholder: msg("All surveys"),
        props: { display: "select", multiple: false },
      },
    ],
    [],
  );
  function replaceQuery(next: { keyword?: string; surveyId?: string; accountId?: string; kind?: string; remark?: string }) {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  }
  async function submitRemark() {
    if (!remarkTarget || remarkPending) return;
    const remark = remarkDraft.trim();
    if (remark === (remarkTarget.remark ?? "").trim()) return;
    setRemarkPending(true);
    try {
      await saveRemark(remarkTarget, remark);
      setRemarkTarget(null);
    } catch {
      // The save handler already reports the error.
    } finally {
      setRemarkPending(false);
    }
  }
  async function openFile(fileId: string) {
    try {
      const result = await surveyApi.createSubmissionFileUrl(fileId);
      const url = typeof result?.url === "string" ? result.url : "";
      if (!url) throw new Error(msg("File link is unavailable"));
      window.open(new URL(url, SERVICE_ORIGIN).toString(), "_blank", "noopener,noreferrer");
    } catch (err) {
      toast.error(toErrorMessage(err, msg("Unable to open the file")));
    }
  }
  return (
    <AccessPageGuard nodeKey={SURVEY_SUBMISSIONS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Submissions")}
          description={
            accountId && title
              ? t("Records from this account submitted to {title}.", { title: title })
              : accountId
                ? t("Records submitted by this account.")
                : title
                  ? t("Records submitted to {title}.", { title: title })
                  : t("Records submitted on this site, including anonymous responses.")
          }
        />
        {!surveyApi.siteId ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <>
            <SurveyMarkSummary
              marks={list.data?.marks as SurveySubmissionMarks | undefined}
              scope={JSON.stringify([surveyApi.siteId, surveyId, keyword, accountId, kind, remarkFilter])}
              active={mark}
              disabled={batchPending}
              onSelect={(next) => {
                if (batchLocked()) return;
                setFilters((current) => ({ ...current, mark: current.mark === next ? "" : next }));
                resetSelection();
                setPage(1);
              }}
            />
            <AppDataView<Filters, SubmissionRow>
            key={`${surveyId}\0${requestedKeyword}\0${requestedAccountId}\0${requestedKind}\0${requestedRemark}\0${mark}`}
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
                const nextSurveyId = surveyFilterId(values.surveyId);
                setFilters(values);
                setSurveyId(nextSurveyId);
                resetSelection();
                setPage(1);
                replaceQuery({
                  keyword: values.keyword.trim(),
                  surveyId: nextSurveyId,
                  accountId: values.accountId.trim(),
                  kind: values.accountId.trim() ? values.kind : "",
                  remark: values.remark,
                });
              },
              onReset: () => {
                if (batchLocked()) return;
                setFilters(defaults);
                setSurveyId("");
                resetSelection();
                setPage(1);
                replaceQuery({ keyword: "", surveyId: "", accountId: "", kind: "", remark: "" });
              },
            }}
            toolbar={{
              showFilterToggle: true,
              filterCount: [keyword, surveyId, mark, remarkFilter, accountId, accountId ? kind : ""].filter(Boolean).length,
              selection: batchSelection(selectedRows.length, [
                ...surveyMarkActions("submissions", (next) => markRows(selectedRows, next)),
                {
                  key: "delete-selected-submissions",
                  label: msg("Delete selected"),
                  variant: "destructive",
                  onClick: () => deleteRows(selectedRows),
                },
              ]),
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
              emptyMessage: msg("No submissions"),
              enableRowSelection: true,
              ...tableSelection,
              isLoading: list.isLoading,
              isError: list.isError && list.data === undefined,
              errorMessage: toErrorMessage(list.error, msg("Unable to load submissions.")),
              columnVisibility: visibility,
              onColumnVisibilityChange: setVisibility,
              columnOrder: order,
              onColumnOrderChange: setOrder,
            }}
            pagination={{
              total,
              selectedCount: selectedRows.length,
              page,
              totalPages,
              pageSize,
              pageSizeOptions: [...surveyPageSizeOptions],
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
          </>
        )}
        <PageSheet
          open={shownDetail !== null}
          onOpenChange={(open) => {
            if (!open) setDetailRow(null);
          }}
          size="editor"
          title={(sheetDetail?.surveyTitle ?? "").trim() ? (
            <span className="block min-w-0 break-words">{(sheetDetail?.surveyTitle ?? "").trim()}</span>
          ) : t("Submission")}
          description={sheetDetail ? <span className="font-mono">{sheetDetail.reference}</span> : undefined}
          headerClassName="min-w-0"
          bodyClassName="min-w-0 px-4 pb-6"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
        >
          {sheetDetail ? (
            <SubmissionDetail
              row={sheetDetail}
              fields={submissionDetailFields(surveyId, sheetDetail.surveyId, answerFields)}
              onOpenFile={(fileId) => void openFile(fileId)}
            />
          ) : null}
        </PageSheet>
        <PageDialog
          open={remarkTarget !== null}
          agentClose={{ blocked: () => remarkPending ? "form_busy"
            : remarkDraft.trim() !== (remarkTarget?.remark ?? "").trim() ? "unsaved_form_draft" : undefined }}
          onOpenChange={(open) => {
            if (open || remarkPending) return;
            setRemarkTarget(null);
          }}
          className="sm:max-w-lg"
          title={t("Remark")}
          description={remarkTarget ? <span>{[remarkTarget.surveyTitle, remarkTarget.reference].filter(Boolean).join(" · ")}</span> : undefined}
          footer={
            <>
              <Button type="button" variant="outline" disabled={remarkPending} onClick={() => setRemarkTarget(null)}>
                {t("Cancel")}
              </Button>
              <Button
                type="button"
                disabled={remarkPending || remarkDraft.trim() === (remarkTarget?.remark ?? "").trim()}
                onClick={() => void submitRemark()}
              >
                {remarkPending ? t("Saving...") : t("Save")}
              </Button>
            </>
          }
        >
          <Textarea
            value={remarkDraft}
            maxLength={2000}
            rows={5}
            placeholder={msg("Add a remark")}
            disabled={remarkPending}
            onChange={(event) => setRemarkDraft(event.target.value)}
          />
        </PageDialog>
      </div>
    </AccessPageGuard>
  );
}

const answerPreviewLimit = 2;

function contentColumns(surveyId: string, fields: readonly AnswerField[]) {
  return [answersColumn(surveyId ? fields : undefined)];
}

function answersColumn(fields?: readonly AnswerField[]): AppTableColumnDef<SubmissionRow> {
  return {
    id: "answers",
    accessorFn: (row) => answerSummary(row, fields),
    header: ({ column }) => <AppTableColumnHeader column={column} title={t("Answers")} />,
    meta: { label: "Answers", className: "align-top" },
    cell: ({ row }) => <AnswersCell row={row.original} fields={fields} />,
  };
}

function AnswersCell({ row, fields }: { row: SubmissionRow; fields?: readonly AnswerField[] }) {
  const lines = orderedAnswers(row, fields).filter((line) => line.value);
  const shown = lines.slice(0, answerPreviewLimit);
  if (!shown.length) return <span className="text-muted-foreground">—</span>;
  const more = lines.length > shown.length;
  return (
    <div className="grid min-w-0">
      {shown.map((line, index) => {
        const text = `${line.label}: ${line.value}`;
        return (
          <div key={line.key} className="flex min-w-0 items-baseline" title={text}>
            <span className="min-w-0 truncate">
              <span className="text-muted-foreground">{line.label}: </span>
              {line.value}
            </span>
            {more && index === shown.length - 1 ? <span className="shrink-0 text-muted-foreground"> ...</span> : null}
          </div>
        );
      })}
    </div>
  );
}

function orderedAnswers(row: SubmissionRow, fields?: readonly AnswerField[]) {
  return orderedSubmissionEntries(row, fields);
}

function answerSummary(row: SubmissionRow, fields?: readonly AnswerField[]) {
  return orderedAnswers(row, fields).filter((line) => line.value).map((line) => `${line.label}: ${line.value}`).join("\n");
}

function ownerLabel(ownerType: string) {
  if (ownerType === "customer") return "Member";
  if (ownerType === "guest") return "Guest";
  return "Anonymous";
}

function SubmissionDetail({
  row,
  fields,
  onOpenFile,
}: {
  row: SubmissionRow;
  fields?: readonly AnswerField[];
  onOpenFile: (fileId: string) => void;
}) {
  const items = detailItems(row, fields);
  const remark = row.remark?.trim() ?? "";
  const account = row.ownerType === "customer" || row.ownerType === "guest" ? row.ownerKey : "";
  return (
    <div className="flex w-full min-w-0 flex-col gap-5 text-sm">
      <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3">
        <DetailFact label="Submitted" value={format(new Date(row.createdAt), "yyyy-MM-dd HH:mm")} />
        <div className="grid gap-1">
          <dt className="text-muted-foreground">{t("Mark")}</dt>
          <dd><SurveyMarkBadge mark={row.mark} /></dd>
        </div>
        <DetailFact label="Identity" value={t(ownerLabel(row.ownerType))} />
        {account ? <DetailFact label="Account" value={account} mono /> : null}
        <DetailFact label="Language" value={row.locale?.trim() || "—"} />
        <DetailFact label="Page" value={row.pagePath?.trim() || "—"} mono wide />
      </dl>
      {remark ? (
        <div className="grid min-w-0 gap-1">
          <div className="text-muted-foreground">{t("Remark")}</div>
          <p className="min-w-0 whitespace-pre-wrap break-words">{remark}</p>
        </div>
      ) : null}
      {items.length ? (
        <div className="grid min-w-0 gap-2">
          <div className="font-medium">{t("Answers")}</div>
          <div className="divide-y overflow-hidden rounded-lg border">
            {items.map((item) => (
              <div key={item.key} className="grid min-w-0 gap-1 px-3 py-2.5">
                <div className="min-w-0 break-words text-xs text-muted-foreground">{item.label}</div>
                {item.choices.length > 1 ? (
                  <ul className="grid min-w-0 gap-1">
                    {item.choices.map((choice, index) => (
                      <li key={`${item.key}-${index}`} className="flex min-w-0 items-start gap-2">
                        {item.images[index] ? <img src={item.images[index]} alt="" className="mt-0.5 size-10 shrink-0 rounded-md object-contain" /> : null}
                        <span className="min-w-0 break-words">{choice}</span>
                      </li>
                    ))}
                  </ul>
                ) : item.value || item.images[0] ? (
                  <div className="flex min-w-0 items-start gap-2">
                    {item.images[0] ? <img src={item.images[0]} alt="" className="mt-0.5 size-16 shrink-0 rounded-md object-contain" /> : null}
                    {item.value ? <div className="min-w-0 whitespace-pre-wrap break-words">{item.value}</div> : null}
                  </div>
                ) : null}
                {item.files.length ? (
                  <div className="flex flex-wrap gap-2">
                    {item.files.map((file) => (
                      <Button key={file.id} variant="outline" size="sm" className="h-auto max-w-full shrink whitespace-normal" onClick={() => onOpenFile(file.id)}>
                        <span className="break-all text-left">{fileName(file.logicalPath)}</span>
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground">{t("This submission has no stored answers.")}</p>
      )}
    </div>
  );
}

function DetailFact({ label, value, mono = false, wide = false }: { label: string; value: string; mono?: boolean; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2 grid min-w-0 gap-1" : "grid min-w-0 gap-1"}>
      <dt className="text-muted-foreground">{t(label)}</dt>
      <dd className={mono ? "break-all font-mono" : "break-words"}>{value}</dd>
    </div>
  );
}

function detailItems(row: SubmissionRow, fields?: readonly AnswerField[]) {
  return submissionDetailItems(row, fields);
}

function fileName(path: string) {
  const name = path.split("/").pop() || path;
  return name;
}
