import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { usePageAgent } from "@admin/common/agent/runtime";
import type { SurveyDefinitionsState } from "../agent/definitions";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { useRouter } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { createSurveyColumns } from "../components/survey-columns";
import { surveyDefinitionStatuses } from "../types/survey-record.ts";
import { surveyKinds } from "../types/survey-kind.ts";
import {
  SURVEY_MENU_NODE_KEY,
  surveyPageSizeOptions,
  surveysQueryKey,
  toErrorMessage,
  type SurveyDefinition,
} from "../lib/survey";
import { useSurveyApi } from "../hooks/use-survey-api";
import { SurveyEditorSheet } from "../components/survey-editor-sheet";
import { t, msg } from "@admin/common/i18n";


const filterSchema = z.object({
  keyword: z.string(),
  status: z.union([z.literal(""), z.enum(surveyDefinitionStatuses)]),
  kind: z.union([z.literal(""), z.enum(surveyKinds)]),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { keyword: "", status: "", kind: "" };

export default function SurveyDefinitionsPage() {
  const confirm = useConfirm();
  const { canAccessNode } = useAccess();
  const router = useRouter();
  const queryClient = useQueryClient();
  const surveyApi = useSurveyApi(useCmsSite());
  const { isLoading, error } = surveyApi;
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(surveyPageSizeOptions[0]);
  const [visibility, setVisibility] = useState<VisibilityState>({});
  const [order, setOrder] = useState<ColumnOrderState>([]);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ open: boolean; surveyId?: string }>({ open: false });
  const {
    rowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    dropIds: dropSelectedIds,
    retain,
    tableSelection,
    selection: batchSelection,
    run: runBatch,
  } = useAppDataBatch();
  const surveyListQuery = useQuery({
    queryKey: surveysQueryKey(surveyApi.siteId),
    queryFn: () => surveyApi.list(),
    enabled: Boolean(surveyApi.siteId),
  });
  const keyword = filters.keyword.trim();
  const filtered = useMemo(() => {
    const items = (surveyListQuery.data ?? []) as SurveyDefinition[];
    return items.filter((item) => {
      if (filters.status && item.status !== filters.status) return false;
      if (filters.kind && item.kind !== filters.kind) return false;
      if (!keyword) return true;
      const needle = keyword.toLowerCase();
      return item.remark.toLowerCase().includes(needle) || item.key.toLowerCase().includes(needle);
    });
  }, [filters.kind, filters.status, surveyListQuery.data, keyword]);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );
  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id]),
    [rowSelection, rows],
  );
  useEffect(() => {
    resetSelection();
    setPage(1);
  }, [surveyApi.siteId, resetSelection]);
  useEffect(() => {
    if (!surveyListQuery.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [surveyListQuery.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const mutation = useMutation({
    mutationFn: async ({
      form,
      action,
    }: {
      form: SurveyDefinition;
      action: "publish" | "unpublish" | "delete";
    }) => {
      setPendingId(form.id);
      if (action === "publish") return surveyApi.publish(form.id);
      if (action === "unpublish") return surveyApi.unpublish(form.id);
      return surveyApi.delete(form.id);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: surveysQueryKey(surveyApi.siteId) });
      await invalidateResolveCache(queryClient, ["survey-definition"]);
    },
    onError: (err) => toast.error(toErrorMessage(err, msg("Unable to update survey"))),
    onSettled: () => setPendingId(null),
  });
  const openSurveyEditor = useCallback((surveyId?: string) => {
    if (!surveyApi.siteId || batchLocked() || pendingId || editor.open) return false;
    if (surveyId && !surveyListQuery.data?.some((survey: SurveyDefinition) => survey.id === surveyId)) return false;
    setEditor({ open: true, surveyId });
    return true;
  }, [surveyApi.siteId, batchLocked, pendingId, editor.open, surveyListQuery.data]);
  usePageAgent<SurveyDefinitionsState>((current) =>
    current.siteId === surveyApi.siteId && Boolean(surveyApi.siteId) && canAccessNode(SURVEY_MENU_NODE_KEY).allowed ? {
      busy: batchPending || Boolean(pendingId) || editor.open,
      editorOpen: editor.open, surveyId: editor.surveyId, openEditor: openSurveyEditor,
    } : undefined);
  const columns = useMemo(
    () =>
      createSurveyColumns({
        pendingId,
        actionsDisabled: batchPending,
        onEdit: (form) => { openSurveyEditor(form.id); },
        onSubmissions: (form) => {
          if (batchLocked()) return;
          const params = new URLSearchParams({ surveyId: form.id });
          router.push(`/survey/submissions?${params.toString()}`);
        },
        onPublish: (form) => {
          if (batchLocked()) return;
          mutation.mutate({ form, action: "publish" });
        },
        onUnpublish: (form) => {
          if (batchLocked()) return;
          mutation.mutate({ form, action: "unpublish" });
        },
        onDelete: async (form) => {
          if (batchLocked()) return;
          const ok = await confirm({
            title: msg("Delete survey?"),
            description: t("Delete {remark}? Submissions are also removed.", { remark: form.remark }),
            variant: "destructive",
            confirmText: "Delete",
          });
          if (ok) mutation.mutate({ form, action: "delete" });
        },
      }),
    [batchLocked, batchPending, confirm, mutation, openSurveyEditor, pendingId, router],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Remark or key") },
      {
        name: "status",
        label: "Status",
        type: "select",
        options: [
          { label: msg("All statuses"), value: "" },
          { label: "Draft", value: "draft" },
          { label: "Published", value: "published" },
          { label: "Closed", value: "closed" },
        ],
      },
      {
        name: "kind",
        label: "Type",
        type: "select",
        options: [
          { label: msg("All types"), value: "" },
          { label: msg("Collection"), value: "collection" },
          { label: "Survey", value: "survey" },
        ],
      },
    ],
    [],
  );
  const filterCount = [keyword, filters.status, filters.kind].filter(Boolean).length;
  const runOnSelected = (
    targets: SurveyDefinition[],
    emptyMessage: string,
    action: "publish" | "unpublish" | "delete",
  ) => {
    if (!surveyApi.siteId || !targets.length || batchLocked()) {
      if (targets.length === 0 && !batchLocked()) toast.message(emptyMessage);
      return;
    }
    const siteId = surveyApi.siteId;
    const count = targets.length;
    const confirmText = action === "publish" ? "Publish" : action === "unpublish" ? "Unpublish" : "Delete";
    const name = targets[0]?.remark ?? "";
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: count === 1
          ? t(action === "publish" ? msg("Publish survey?") : action === "unpublish" ? msg("Unpublish survey?") : msg("Delete survey?"))
          : t(action === "publish" ? msg("Publish {count} surveys?") : action === "unpublish" ? msg("Unpublish {count} surveys?") : msg("Delete {count} surveys?"), { count }),
        description: count === 1
          ? t(action === "delete" ? msg("Delete {name}? Submissions are also removed.") : action === "publish" ? msg("Publish {name}?") : msg("Unpublish {name}?"), { name })
          : t(action === "delete" ? msg("Delete {count} surveys? Submissions are also removed.") : action === "publish" ? msg("Publish {count} surveys?") : msg("Unpublish {count} surveys?"), { count }),
        variant: action === "delete" ? "destructive" : "default",
        confirmText,
      }),
      prepare: (items) => {
        const latest = latestListedRows(
          queryClient.getQueryData<SurveyDefinition[]>(surveysQueryKey(siteId)),
          items,
        );
        if (action === "publish") return latest.filter((row) => row.status !== "published");
        if (action === "unpublish") return latest.filter((row) => row.status === "published");
        return latest;
      },
      execute: async (row) => {
        if (action === "publish") await surveyApi.publish(row.id);
        else if (action === "unpublish") await surveyApi.unpublish(row.id);
        else await surveyApi.delete(row.id);
        return row.id;
      },
      onSettled: async (ids, failure) => {
        if (ids.length) {
          dropSelectedIds(ids);
          toast.success(ids.length === 1
            ? t(action === "publish" ? msg("Survey published") : action === "unpublish" ? msg("Survey unpublished") : msg("Survey deleted"))
            : t(action === "publish" ? msg("Published {count} surveys") : action === "unpublish" ? msg("Unpublished {count} surveys") : msg("Deleted {count} surveys"), { count: ids.length }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, action === "publish" ? msg("Unable to publish survey") : action === "unpublish" ? msg("Unable to unpublish survey") : msg("Unable to delete survey")));
        else if (!ids.length) toast.message(t(action === "publish" ? msg("No surveys were published") : action === "unpublish" ? msg("No surveys were unpublished") : msg("No surveys were deleted")));
        try {
          await queryClient.invalidateQueries({ queryKey: surveysQueryKey(siteId) });
          await invalidateResolveCache(queryClient, ["survey-definition"]);
        } catch {
          // Finished surveys are already removed from the selection.
        }
      },
    });
  };
  return (
    <AccessPageGuard nodeKey={SURVEY_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Definitions")}
          description={t("Create, publish, and collect submissions for the current site.")}
        />
        {!surveyApi.siteId ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <AppDataView<Filters, SurveyDefinition>
            className="w-full min-w-0"
            filterForm={{
              schema: filterSchema,
              defaultValues: filters,
              fields: filterFields,
              layout: { columns: { base: 1, md: 3 }, maxWidth: "full" },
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
              filterCount,
              selection: batchSelection(selectedRows.length, [
                {
                  key: "publish-selected-surveys",
                  label: msg("Publish selected"),
                  onClick: () => runOnSelected(
                    selectedRows.filter((row) => row.status !== "published"),
                    t("No unpublished surveys selected"),
                    "publish",
                  ),
                },
                {
                  key: "unpublish-selected-surveys",
                  label: msg("Unpublish selected"),
                  onClick: () => runOnSelected(
                    selectedRows.filter((row) => row.status === "published"),
                    t("No published surveys selected"),
                    "unpublish",
                  ),
                },
                {
                  key: "delete-selected-surveys",
                  label: msg("Delete selected"),
                  variant: "destructive",
                  onClick: () => runOnSelected(selectedRows, t("No surveys selected"), "delete"),
                },
              ]),
              leftActions: [
                {
                  key: "create-survey",
                  label: "Create survey",
                  icon: <Plus className="size-4" />,
                  variant: "default",
                  disabled: batchPending,
                  onClick: () => { openSurveyEditor(); },
                },
              ],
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
              emptyMessage: msg("No surveys"),
              isLoading: surveyListQuery.isLoading,
              isError: surveyListQuery.isError && surveyListQuery.data === undefined,
              errorMessage: toErrorMessage(surveyListQuery.error, msg("Unable to load surveys.")),
              columnVisibility: visibility,
              onColumnVisibilityChange: setVisibility,
              columnOrder: order,
              onColumnOrderChange: setOrder,
              enableRowSelection: true,
              ...tableSelection,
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
        )}
      </div>
      {surveyApi.siteId ? (
        <SurveyEditorSheet
          surveyId={editor.surveyId}
          open={editor.open}
          onOpenChange={(open) => {
            if (!open) setEditor({ open: false });
          }}
        />
      ) : null}
    </AccessPageGuard>
  );
}
