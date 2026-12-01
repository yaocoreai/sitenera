import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useResolvedIds } from "@admin/common/query/resolve-cached";
import { toast } from "sonner";
import { z } from "zod";

import { chatApi, type ChatMark, type ChatSubmissionRow } from "@admin/api/modules/chat";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { ChatSubmissionDetail } from "../components/chat-submission-detail";
import { createChatSubmissionColumns } from "../components/chat-submission-columns";
import { chatMessageResolveScope, loadChatMessages } from "../lib/resolve-messages";
import { ChatMarkSummary } from "../components/chat-mark-summary";
import { CHAT_SUBMISSIONS_MENU_NODE_KEY, chatMarkActions, chatMarkFilterOptions, chatMarkLabel, chatMarks, chatMessageTypeLabel, chatMessagesQueryKey, chatPageSizeOptions, chatSubmissionKinds, chatSubmissionsQueryKey, toErrorMessage } from "../lib/chat";
import { useT, msg } from "@admin/common/i18n";

const filterSchema = z.object({
  mark: z.union([z.literal(""), z.enum(chatMarks)]),
  messageId: z.string(),
  kind: z.union([z.literal(""), z.enum(chatSubmissionKinds)]),
  keyword: z.string(),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { mark: "", messageId: "", kind: "", keyword: "" };

export default function ChatSubmissionsPage() {
  const t = useT();
  const confirm = useConfirm();
  const client = useQueryClient();
  const { activeSite: site, isLoading, error } = useCmsSite();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(chatPageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const detailTriggerId = useRef<string | null>(null);
  const [detail, setDetail] = useState<{ siteId: string; row: ChatSubmissionRow } | null>(null);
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
  const messageId = filters.messageId.trim();
  const keyword = filters.keyword.trim();
  const mark = filters.mark;
  const messages = useQuery({
    queryKey: [...chatMessagesQueryKey(site?.id), "submission-filter"],
    queryFn: () => chatApi.messages({ siteId: site!.id, page: 1, pageSize: 100, kind: "message" }),
    enabled: Boolean(site?.id),
  });
  const queryKey = chatSubmissionsQueryKey(site?.id, { messageId, kind: filters.kind, keyword, mark, page, pageSize });
  const list = useQuery({
    queryKey,
    queryFn: () => chatApi.submissions({
      siteId: site!.id,
      page,
      pageSize,
      ...(messageId ? { messageId } : {}),
      ...(filters.kind ? { kind: filters.kind } : {}),
      ...(keyword ? { keyword } : {}),
      ...(mark ? { mark } : {}),
    }),
    enabled: Boolean(site?.id),
  });
  const rows = list.data?.items ?? [];
  const detailRow = detail && detail.siteId === site?.id
    ? rows.find((row) => row.id === detail.row.id) ?? detail.row
    : null;
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id]),
    [rowSelection, rows],
  );
  useEffect(() => {
    resetSelection();
    setDetail(null);
    setPage(1);
  }, [resetSelection, site?.id]);
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const messageIds = useMemo(
    () => [...new Set((list.data?.items ?? []).map((row) => row.messageId))],
    [list.data?.items],
  );
  const resolvedMessages = useResolvedIds({
    scope: chatMessageResolveScope("message"),
    ids: messageIds,
    enabled: Boolean(site?.id) && messageIds.length > 0,
    load: loadChatMessages(site?.id ?? "", "message"),
    idOf: (row) => row.id,
  });
  const keywordsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of resolvedMessages.data ?? []) map.set(item.id, item.keywords);
    return map;
  }, [resolvedMessages.data]);
  const markRows = useCallback((targets: readonly ChatSubmissionRow[], next: ChatMark) => {
    if (!site || !targets.length || batchLocked()) return;
    const siteId = site.id;
    const label = t(chatMarkLabel(next));
    void runBatch({
      items: targets,
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: ChatSubmissionRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await chatApi.markSubmission({ siteId, id: row.id, mark: next });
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
          await client.invalidateQueries({ queryKey: chatSubmissionsQueryKey(siteId) });
        } catch {
          // Marked rows stay selected until the list reloads.
        }
      },
    });
  }, [batchLocked, client, queryKey, runBatch, site, t]);
  const columns = useMemo(
    () => createChatSubmissionColumns({
      keywordsById,
      actionsDisabled: batchPending,
      onView: (row) => {
        if (!site?.id || batchLocked()) return;
        detailTriggerId.current = row.id;
        setDetail({ siteId: site.id, row });
      },
      onMark: (row, next) => markRows([row], next),
    }),
    [batchLocked, batchPending, keywordsById, markRows, site?.id],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "mark", label: "Mark", type: "select", options: chatMarkFilterOptions() },
      {
        name: "messageId",
        label: "Message",
        type: "autocomplete",
        placeholder: msg("All messages"),
        props: { emitValueOnly: true },
        options: (messages.data?.items ?? []).map((item) => ({
          label: `${t(chatMessageTypeLabel(item.type))} · ${item.keywords || t("Message")}`,
          value: item.id,
        })),
      },
      {
        name: "kind",
        label: "Kind",
        type: "select",
        options: [
          { label: msg("All kinds"), value: "" },
          { label: msg("Choice"), value: "choice" },
          { label: msg("Form"), value: "form" },
        ],
      },
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Submitted values") },
    ],
    [messages.data, t],
  );
  const filterCount = [mark, messageId, filters.kind, keyword].filter(Boolean).length;
  const deleteSelected = () => {
    if (!site || !selectedRows.length || batchLocked()) return;
    const targets = selectedRows;
    const count = targets.length;
    const siteId = site.id;
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: count === 1 ? msg("Delete submission?") : msg("Delete selected submissions?"),
        description: count === 1
          ? msg("Delete this submission? The conversation keeps the answer stored on the message.")
          : t("Delete {count} submissions? Conversations keep the answers stored on the messages.", { count: count }),
        variant: "destructive",
        confirmText: "Delete",
      }),
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: ChatSubmissionRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await chatApi.deleteSubmission({ siteId, id: row.id });
        return row.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropSelectedIds(removedIds);
          setDetail((current) => current?.siteId === siteId && removedIds.includes(current.row.id) ? null : current);
          toast.success(removedIds.length === 1 ? t("Submission deleted") : t("Deleted {length} submissions", { length: removedIds.length }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to delete submission")));
        else if (!removedIds.length) toast.message(t("No submissions were deleted"));
        try {
          await client.invalidateQueries({ queryKey: chatSubmissionsQueryKey(siteId) });
        } catch {
          // Deleted submissions are already removed from the selection.
        }
      },
    });
  };
  return (
    <AccessPageGuard nodeKey={CHAT_SUBMISSIONS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Submissions")}
          description={t("Choices and form values visitors submitted. Mark spam, then delete that selection.")}
        />
        {!site ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <>
            <ChatMarkSummary
              marks={list.data?.marks}
              scope={JSON.stringify([site.id, messageId, filters.kind, keyword])}
              active={mark}
              disabled={batchPending}
              onSelect={(next) => {
                if (batchLocked()) return;
                setFilters((current) => ({ ...current, mark: current.mark === next ? "" : next }));
                resetSelection();
                setPage(1);
              }}
            />
            <AppDataView<Filters, ChatSubmissionRow>
              className="w-full min-w-0"
              filterForm={{
                urlQuery: false,
                schema: filterSchema,
                defaultValues: filters,
                fields: filterFields,
                layout: { columns: { base: 1, md: 4 }, maxWidth: "full" },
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
                  ...chatMarkActions("submissions", (next) => markRows(selectedRows, next)),
                  {
                    key: "delete-selected-submissions",
                    label: msg("Delete selected"),
                    variant: "destructive",
                    onClick: deleteSelected,
                  },
                ]),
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
                emptyMessage: msg("No submissions"),
                isLoading: list.isLoading,
                isError: list.isError && list.data === undefined,
                errorMessage: toErrorMessage(list.error, msg("Unable to load submissions.")),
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
                pageSizeOptions: [...chatPageSizeOptions],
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
            <ChatSubmissionDetail
              row={detailRow}
              title={detailRow ? keywordsById.get(detailRow.messageId)?.trim() : undefined}
              onClose={() => setDetail(null)}
              onCloseAutoFocus={(event) => {
                const id = detailTriggerId.current;
                if (!id) return;
                event.preventDefault();
                requestAnimationFrame(() => {
                  if (detailTriggerId.current !== id) return;
                  document.querySelector<HTMLButtonElement>(`[data-chat-submission-action="${CSS.escape(id)}"]:enabled`)?.focus();
                });
              }}
            />
          </>
        )}
      </div>
    </AccessPageGuard>
  );
}
