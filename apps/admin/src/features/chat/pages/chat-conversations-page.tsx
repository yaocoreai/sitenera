import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { chatApi, type ChatConversationRow, type ChatMark } from "@admin/api/modules/chat";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { createChatConversationColumns } from "../components/chat-conversation-columns";
import { ChatMarkSummary } from "../components/chat-mark-summary";
import { ChatConversationSheet } from "../components/chat-conversation-sheet";
import { CHAT_CONVERSATIONS_MENU_NODE_KEY, chatConversationsQueryKey, chatMarkActions, chatMarkFilterOptions, chatMarkLabel, chatMarks, toErrorMessage } from "../lib/chat";
import { t, msg } from "@admin/common/i18n";

const filterSchema = z.object({
  mark: z.union([z.literal(""), z.enum(chatMarks)]),
  path: z.string(),
  locale: z.string(),
  keyword: z.string(),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { mark: "", path: "", locale: "", keyword: "" };
const pageSizeOptions = [10, 20, 50, 100];

export default function ChatConversationsPage() {
  const confirm = useConfirm();
  const client = useQueryClient();
  const { activeSite: site, isLoading, error } = useCmsSite();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]!);
  const [selected, setSelected] = useState<ChatConversationRow>();
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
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
  const path = filters.path.trim();
  const locale = filters.locale.trim();
  const keyword = filters.keyword.trim();
  const mark = filters.mark;
  const queryKey = chatConversationsQueryKey(site?.id, { path, locale, keyword, mark, page, pageSize });
  const list = useQuery({
    queryKey,
    queryFn: () => chatApi.conversations({
      siteId: site!.id,
      page,
      pageSize,
      ...(path ? { path } : {}),
      ...(locale ? { locale } : {}),
      ...(keyword ? { keyword } : {}),
      ...(mark ? { mark } : {}),
    }),
    enabled: Boolean(site?.id),
  });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id]),
    [rowSelection, rows],
  );
  useEffect(() => {
    resetSelection();
    setPage(1);
    setSelected(undefined);
  }, [resetSelection, site?.id]);
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const markRows = useCallback((targets: readonly ChatConversationRow[], next: ChatMark) => {
    if (!site || !targets.length || batchLocked()) return;
    const siteId = site.id;
    const label = t(chatMarkLabel(next));
    void runBatch({
      items: targets,
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: ChatConversationRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await chatApi.markConversation({ siteId, id: row.id, mark: next });
        return row.id;
      },
      onSettled: async (markedIds, failure) => {
        if (markedIds.length) {
          toast.success(markedIds.length === 1
            ? t("Marked 1 conversation as {label}", { label: label })
            : t("Marked {length} conversations as {label}", { length: markedIds.length, label: label }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to mark conversation")));
        else if (!markedIds.length) toast.message(t("No conversations were marked"));
        try {
          await client.invalidateQueries({ queryKey: ["chat", "conversations", siteId] });
        } catch {
          // Marked rows stay selected until the list reloads.
        }
      },
    });
  }, [batchLocked, client, queryKey, runBatch, site]);
  const columns = useMemo(
    () =>
      createChatConversationColumns({
        actionsDisabled: batchPending,
        onOpen: (row) => {
          if (batchLocked()) return;
          setSelected(row);
        },
        onMark: (row, next) => markRows([row], next),
      }),
    [batchLocked, batchPending, markRows],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "mark", label: "Mark", type: "select", options: chatMarkFilterOptions() },
      { name: "path", label: "Page", type: "input", placeholder: msg("Path contains") },
      { name: "locale", label: "Locale", type: "input", placeholder: msg("Locale contains") },
      { name: "keyword", label: "Message", type: "input", placeholder: msg("Message contains") },
    ],
    [],
  );
  const filterCount = [mark, path, locale, keyword].filter(Boolean).length;
  const deleteSelected = () => {
    if (!site || !selectedRows.length || batchLocked()) return;
    const targets = selectedRows;
    const count = targets.length;
    const siteId = site.id;
    void runBatch({
      items: targets,
      confirm: () => confirm({
        title: count === 1 ? msg("Delete conversation?") : msg("Delete selected conversations?"),
        description: count === 1
          ? msg("Delete this conversation? Its messages, submissions, and choice records are removed too.")
          : t("Delete {count} conversations? Their messages, submissions, and choice records are removed too.", { count: count }),
        variant: "destructive",
        confirmText: "Delete",
      }),
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: ChatConversationRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await chatApi.deleteConversation({ siteId, id: row.id });
        return row.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropSelectedIds(removedIds);
          setSelected((current) => current && removedIds.includes(current.id) ? undefined : current);
          toast.success(removedIds.length === 1 ? t("Conversation deleted") : t("Deleted {length} conversations", { length: removedIds.length }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to delete conversation")));
        else if (!removedIds.length) toast.message(t("No conversations were deleted"));
        try {
          await client.invalidateQueries({ queryKey: ["chat", "conversations", siteId] });
        } catch {
          // Deleted conversations are already removed from the selection.
        }
      },
    });
  };
  return (
    <AccessPageGuard nodeKey={CHAT_CONVERSATIONS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Conversations")}
          description={t("Text and card messages, grouped by turn. Mark spam, then delete that selection.")}
        />
        {!site ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <>
            <ChatMarkSummary
              marks={list.data?.marks}
              scope={JSON.stringify([site.id, path, locale, keyword])}
              active={mark}
              disabled={batchPending}
              onSelect={(next) => {
                if (batchLocked()) return;
                setFilters((current) => ({ ...current, mark: current.mark === next ? "" : next }));
                resetSelection();
                setPage(1);
              }}
            />
            <AppDataView<Filters, ChatConversationRow>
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
                  ...chatMarkActions("conversations", (next) => markRows(selectedRows, next)),
                  {
                    key: "delete-selected-conversations",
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
                emptyMessage: msg("No conversations"),
                isLoading: list.isLoading,
                isError: list.isError && list.data === undefined,
                errorMessage: toErrorMessage(list.error, msg("Unable to load conversations.")),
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
                pageSizeOptions,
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
      </div>
      {site ? (
        <ChatConversationSheet
          open={Boolean(selected)}
          onOpenChange={(open) => {
            if (!open) setSelected(undefined);
          }}
          siteId={site.id}
          conversationId={selected?.id}
        />
      ) : null}
    </AccessPageGuard>
  );
}
