import { useEffect, useMemo, useRef, useState } from "react";
import type { ColumnOrderState, ExpandedState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { chatApi, type ChatLibraryRow } from "@admin/api/modules/chat";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { createChatMessageColumns } from "../components/chat-message-columns";
import { ChatLibraryKnowledgePreview, ChatMessagePreview } from "../components/chat-message-preview";
import { ChatMessageSheet } from "../components/chat-message-sheet";
import { CHAT_MESSAGES_MENU_NODE_KEY, chatKnowledgeTypeOptions, chatKnowledgeTypes, chatLibraryKindOptions, chatLibraryKinds, chatLibraryTypeOptions, chatLibraryTypes, chatMessageTypeOptions, chatMessageTypes, chatMessagesQueryKey, chatPageSizeOptions, toErrorMessage, type ChatKnowledgeType, type ChatMessageType } from "../lib/chat";
import { t, msg } from "@admin/common/i18n";

function clearExpanded(current: ExpandedState, ids: readonly string[]) {
  if (current === true || !ids.length) return current;
  const next = { ...current };
  let changed = false;
  for (const id of ids) {
    if (!next[id]) continue;
    delete next[id];
    changed = true;
  }
  return changed ? next : current;
}

const filterSchema = z.object({
  keyword: z.string(),
  kind: z.union([z.literal("all"), z.enum(chatLibraryKinds)]),
  type: z.union([z.literal(""), z.enum(chatLibraryTypes)]),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = { keyword: "", kind: "all", type: "" };

function libraryKind(kind: Filters["kind"]) {
  return kind === "all" ? undefined : kind;
}

function typeFits(kind: Filters["kind"], type: Filters["type"]) {
  if (!type) return true;
  if (kind === "message") return chatMessageTypes.includes(type as ChatMessageType);
  if (kind === "knowledge") return chatKnowledgeTypes.includes(type as ChatKnowledgeType);
  return true;
}

function appliedFilters(values: Filters): Filters {
  return typeFits(values.kind, values.type) ? values : { ...values, type: "" };
}

function entryName(kind: string | undefined, count = 1) {
  if (kind === "knowledge") return t(count === 1 ? "corpus entry" : "corpus entries");
  if (kind === "message") return t(count === 1 ? "Message" : "Messages");
  return t(count === 1 ? "Entry" : "Entries");
}

export default function ChatMessagesPage() {
  const confirm = useConfirm();
  const client = useQueryClient();
  const { activeSite: site, isLoading, error } = useCmsSite();
  const [filters, setFilters] = useState(defaults);
  const [filterKind, setFilterKind] = useState<Filters["kind"]>(defaults.kind);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(chatPageSizeOptions[0]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<ChatLibraryRow>();
  const editingId = useRef<string | undefined>(undefined);
  editingId.current = editing?.id;
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [expanded, setExpanded] = useState<ExpandedState>({});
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
  const keyword = filters.keyword.trim();
  const kind = libraryKind(filters.kind);
  const queryKey = chatMessagesQueryKey(site?.id, { keyword, kind: kind ?? "", type: filters.type, page, pageSize });
  const list = useQuery({
    queryKey,
    queryFn: () => chatApi.messages({
      siteId: site!.id,
      page,
      pageSize,
      ...(keyword ? { keyword } : {}),
      ...(kind ? { kind } : {}),
      ...(filters.type ? { type: filters.type } : {}),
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
    setSheetOpen(false);
    setEditing(undefined);
    setExpanded({});
  }, [resetSelection, site?.id]);
  useEffect(() => {
    setFilterKind(filters.kind);
  }, [filters.kind]);
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const remove = useMutation({
    mutationFn: (row: ChatLibraryRow) => chatApi.deleteMessage({ siteId: site!.id, id: row.id }),
    onSuccess: async (_result, row) => {
      toast.success(t(row.kind === "knowledge" ? msg("Corpus deleted") : msg("Message deleted")));
      dropSelectedIds([row.id]);
      setExpanded((current) => clearExpanded(current, [row.id]));
      if (editingId.current === row.id) {
        setSheetOpen(false);
        setEditing(undefined);
      }
      await client.invalidateQueries({ queryKey: chatMessagesQueryKey(site?.id) });
      await invalidateResolveCache(client, ["chat-message"]);
    },
    onError: (err) => toast.error(toErrorMessage(err, msg("Unable to delete message"))),
  });
  const columns = useMemo(
    () =>
      createChatMessageColumns({
        actionsDisabled: remove.isPending || batchPending,
        onEdit: (row) => {
          if (batchLocked()) return;
          setEditing(row);
          setSheetOpen(true);
        },
        onDelete: async (row) => {
          if (batchLocked()) return;
          const ok = await confirm({
            title: row.kind === "knowledge" ? msg("Delete corpus?") : msg("Delete message?"),
            description: t("Delete this {keywords} {entry}? Existing conversation snapshots stay as they were stored.", { keywords: row.keywords, entry: entryName(row.kind) }),
          });
          if (ok) remove.mutate(row);
        },
      }),
    [batchLocked, batchPending, confirm, remove],
  );
  const deleteSelected = () => {
    if (!site || !selectedRows.length || batchLocked()) return;
    const targets = selectedRows;
    const count = targets.length;
    const siteId = site.id;
    void runBatch({
      items: targets,
      confirm: () => {
        const kind = targets.every((row) => row.kind === "knowledge")
          ? "knowledge"
          : targets.every((row) => row.kind === "message")
            ? "message"
            : "";
        const name = entryName(kind, count);
        return confirm({
          title: count === 1
            ? t("Delete {name}?", { name: name })
            : t("Delete selected {name}?", { name: name }),
          description: count === 1
            ? t("Delete this {target} {name}? Existing conversation snapshots stay as they were stored.", { target: targets[0]?.keywords || t("selected"), name: name })
            : t("Delete {count} {name}? Existing conversation snapshots stay as they were stored.", { count: count, name: name }),
          variant: "destructive",
          confirmText: "Delete",
        });
      },
      prepare: (items) => latestListedRows(
        client.getQueryData<{ items?: ChatLibraryRow[] }>(queryKey)?.items,
        items,
      ),
      execute: async (row) => {
        await chatApi.deleteMessage({ siteId, id: row.id });
        return row.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropSelectedIds(removedIds);
          setExpanded((current) => clearExpanded(current, removedIds));
          if (editingId.current && removedIds.includes(editingId.current)) {
            setSheetOpen(false);
            setEditing(undefined);
          }
          toast.success(removedIds.length === 1 ? t("Entry deleted") : t("Deleted {length} entries", { length: removedIds.length }));
        }
        if (failure) toast.error(toErrorMessage(failure.error, msg("Unable to delete message")));
        else if (!removedIds.length) toast.message(t("No messages were deleted"));
        try {
          await client.invalidateQueries({ queryKey: chatMessagesQueryKey(siteId) });
          await invalidateResolveCache(client, ["chat-message"]);
        } catch {
          // Deleted messages are already removed from the selection.
        }
      },
    });
  };
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Keywords, prompt, remark, or content") },
      {
        name: "kind",
        label: "Kind",
        type: "select",
        options: [
          { label: msg("All kinds"), value: "all" },
          ...chatLibraryKindOptions(),
        ],
        props: { clearable: false },
      },
      {
        name: "type",
        label: "Type",
        type: "select",
        options: [
          { label: msg("All types"), value: "" },
          ...(filterKind === "knowledge"
            ? chatKnowledgeTypeOptions()
            : filterKind === "message"
              ? chatMessageTypeOptions()
              : chatLibraryTypeOptions()),
        ],
      },
    ],
    [filterKind],
  );
  const filterCount = [keyword, libraryKind(filters.kind), filters.type].filter(Boolean).length;
  return (
    <AccessPageGuard nodeKey={CHAT_MESSAGES_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Messages")}
          description={t("Messages the window can show, plus corpus written as markdown.")}
        />
        {!site ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <AppDataView<Filters, ChatLibraryRow>
            key={`${filters.kind}:${filters.type}`}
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
                setFilters(appliedFilters(values));
                resetSelection();
                setPage(1);
              },
              onValuesChange: (values, form) => {
                if (values.kind === filterKind) return;
                setFilterKind(values.kind);
                if (values.type && !typeFits(values.kind, values.type)) form.setValue("type", "");
              },
              onReset: () => {
                if (batchLocked()) return;
                setFilters(defaults);
                setFilterKind(defaults.kind);
                resetSelection();
                setPage(1);
              },
            }}
            toolbar={{
              showFilterToggle: true,
              filterCount,
              selection: batchSelection(selectedRows.length, [{
                key: "delete-selected-messages",
                label: msg("Delete selected"),
                variant: "destructive",
                onClick: deleteSelected,
              }]),
              leftActions: [
                {
                  key: "add-message",
                  label: filters.kind === "knowledge" ? msg("Add corpus") : "Add message",
                  icon: <Plus className="size-4" />,
                  variant: "default",
                  disabled: batchPending,
                  onClick: () => {
                    if (batchLocked()) return;
                    setEditing(undefined);
                    setSheetOpen(true);
                  },
                },
              ],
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
              emptyMessage: filters.kind === "knowledge" ? msg("No corpus") : filters.kind === "message" ? "No messages" : "No entries",
              isLoading: list.isLoading,
              isError: list.isError && list.data === undefined,
              errorMessage: toErrorMessage(list.error, msg("Unable to load messages.")),
              columnVisibility,
              onColumnVisibilityChange: setColumnVisibility,
              columnOrder,
              onColumnOrderChange: setColumnOrder,
              enableRowSelection: true,
              ...tableSelection,
              expandable: {
                expanded,
                onExpandedChange: setExpanded,
                getRowCanExpand: () => true,
                renderExpandedContent: (row) => row.kind === "knowledge"
                  ? <ChatLibraryKnowledgePreview row={row} />
                  : <ChatMessagePreview siteId={site.id} id={row.id} updatedAt={row.updatedAt} />,
              },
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
        )}
      </div>
      {site ? (
        <ChatMessageSheet
          open={sheetOpen}
          onOpenChange={(open) => {
            setSheetOpen(open);
            if (!open) setEditing(undefined);
          }}
          siteId={site.id}
          row={editing}
          initialKind={filters.kind === "knowledge" ? "knowledge" : "message"}
          onSaved={(saved) => {
            if (filters.kind === "all" || filters.kind === saved.kind) return;
            setFilters((current) => appliedFilters({ ...current, kind: saved.kind, type: "" }));
            setPage(1);
            resetSelection();
          }}
        />
      ) : null}
    </AccessPageGuard>
  );
}
