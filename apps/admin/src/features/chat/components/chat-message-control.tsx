import { useEffect, useMemo, useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext, useWatch } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";

import { useResolvedIds } from "@admin/common/query/resolve-cached";
import type { ColumnOrderState, ExpandedState, RowSelectionState, Updater, VisibilityState } from "@tanstack/react-table";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Eye, EyeClosed, GripVertical, Plus } from "lucide-react";
import { z } from "zod";

import { chatApi, type ChatLibraryRow } from "@admin/api/modules/chat";
import { chatMessageResolveScope, loadChatMessages } from "@admin/features/chat/lib/resolve-messages";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { SummaryListItemActions } from "@admin/common/form/summary-list-item-actions";
import type { FormControlComponentProps, FormFieldSchema, FormValueFieldSchema } from "@admin/common/form/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@admin/common/ui/alert-dialog";
import { Button } from "@admin/common/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { FormField, FormFieldBody, FormFieldHeader, FormItem, FormMessage } from "@admin/common/ui/form";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { cn } from "@admin/common/utils/style";
import { useCmsFormSiteId } from "@admin/features/cms/public";
import { chatKnowledgeTypeOptions, chatLibraryKindOptions, chatLibraryKinds, chatLibraryTypeOptions, chatLibraryTypes, chatMessageTypeLabel, chatMessageTypeOptions, chatMessagesQueryKey, chatMessageTypes, chatPageSizeOptions, toErrorMessage, type ChatMessageType } from "../lib/chat";
import { createChatMessageColumns } from "./chat-message-columns";
import { ChatLibraryKnowledgePreview, ChatMessagePreview } from "./chat-message-preview";
import { ChatMessageSheet } from "./chat-message-sheet";
import { t, msg } from "@admin/common/i18n";

const pickerFilters = z.object({
  keyword: z.string(),
  kind: z.union([z.literal("all"), z.enum(chatLibraryKinds)]).default("all"),
  type: z.union([z.literal(""), z.enum(chatLibraryTypes)]),
});
type PickerFilters = z.infer<typeof pickerFilters>;
const emptyPickerFilters: PickerFilters = { keyword: "", kind: "all", type: "" };

function pickerTypeFits(kind: PickerFilters["kind"], type: PickerFilters["type"]) {
  if (!type) return true;
  if (kind === "message") return chatMessageTypes.includes(type as ChatMessageType);
  if (kind === "knowledge") return type === "corpus";
  return true;
}

function ChatMessagePicker({
  open,
  siteId,
  selectedId,
  selectedIds,
  multiple = false,
  messageType,
  requireType = false,
  library = false,
  limit,
  onOpenChange,
  onSelect,
  onSelectMany,
}: {
  open: boolean;
  siteId?: string;
  selectedId?: string;
  selectedIds?: readonly string[];
  multiple?: boolean;
  messageType?: ChatMessageType;
  requireType?: boolean;
  /** Lists corpus entries and messages. Message pickers stay on kind message. */
  library?: boolean;
  limit?: number;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string) => void;
  onSelectMany?: (ids: readonly string[]) => void;
}) {
  const [filters, setFilters] = useState<PickerFilters>(emptyPickerFilters);
  const [filterKind, setFilterKind] = useState<PickerFilters["kind"]>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(chatPageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [picked, setPicked] = useState<ChatLibraryRow[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [session, setSession] = useState(0);
  const appliedSelection = useRef<string | null>(null);
  const userEdited = useRef(false);
  const openEdge = useRef(open);
  const typeEdge = useRef(messageType);
  const seedKey = multiple ? (selectedIds ?? []).join("\n") : "";
  const seedIds = useMemo(() => (seedKey ? seedKey.split("\n") : []), [seedKey]);
  if (typeEdge.current !== messageType) {
    typeEdge.current = messageType;
    appliedSelection.current = null;
    setPicked([]);
    setPage(1);
    setExpanded({});
  }
  if (openEdge.current !== open) {
    openEdge.current = open;
    appliedSelection.current = null;
    userEdited.current = false;
    if (open) {
      setFilters(emptyPickerFilters);
      setFilterKind("all");
      setPage(1);
      setPageSize(chatPageSizeOptions[0]);
      setColumnVisibility({});
      setColumnOrder([]);
      setExpanded({});
      setPicked([]);
      setCreateOpen(false);
      setSession((value) => value + 1);
    } else {
      setCreateOpen(false);
    }
  }
  const ready = Boolean(siteId) && (!requireType || Boolean(messageType));
  const keyword = filters.keyword.trim();
  const filterType = messageType || filters.type;
  const queryKind = library ? (filters.kind === "all" ? undefined : filters.kind) : "message";
  const list = useQuery({
    queryKey: [...chatMessagesQueryKey(siteId, { keyword, kind: queryKind ?? "", type: filterType, page, pageSize }), "picker", library ? "library" : "message"],
    queryFn: () => chatApi.messages({
      siteId: siteId!,
      page,
      pageSize,
      ...(queryKind ? { kind: queryKind } : {}),
      ...(keyword ? { keyword } : {}),
      ...(filterType ? { type: filterType } : {}),
    }),
    enabled: open && ready,
  });
  const resolveKind = library ? undefined : "message" as const;
  const currentQuery = useResolvedIds({
    scope: chatMessageResolveScope(resolveKind),
    ids: selectedId ? [selectedId] : [],
    enabled: open && !multiple && Boolean(siteId && selectedId),
    load: loadChatMessages(siteId ?? "", resolveKind),
    idOf: (row) => row.id,
  });
  const seedQuery = useResolvedIds({
    scope: chatMessageResolveScope(resolveKind),
    ids: seedIds,
    enabled: open && multiple && seedIds.length > 0 && Boolean(siteId),
    load: loadChatMessages(siteId ?? "", resolveKind),
    idOf: (row) => row.id,
  });
  const items = ready ? list.data?.items ?? [] : [];
  const current = currentQuery.data?.find((item) => item.id === selectedId);
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = Math.min(page, totalPages);
  if (list.data && page > totalPages) setPage(totalPages);
  const columns = useMemo(() => createChatMessageColumns(), []);
  const queryFields = useMemo<FormFieldSchema<PickerFilters>[]>(() => {
    const keywordField: FormFieldSchema<PickerFilters> = {
      name: "keyword",
      label: "Keyword",
      type: "input",
      placeholder: msg("Keywords, prompt, remark, or content"),
    };
    if (messageType) return [keywordField];
    const typeField: FormFieldSchema<PickerFilters> = {
      name: "type",
      label: "Type",
      type: "select",
      options: [
        { label: msg("All types"), value: "" },
        ...(library
          ? filterKind === "knowledge"
            ? chatKnowledgeTypeOptions()
            : filterKind === "message"
              ? chatMessageTypeOptions()
              : chatLibraryTypeOptions()
          : chatMessageTypeOptions()),
      ],
    };
    if (!library) return [keywordField, typeField];
    return [
      keywordField,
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
      typeField,
    ];
  }, [filterKind, library, messageType]);
  const rowSelection = useMemo<RowSelectionState>(
    () => Object.fromEntries(picked.map((row) => [row.id, true])),
    [picked],
  );
  const seedPending = multiple && seedIds.length > 0 && !seedQuery.isSuccess && !seedQuery.isError;
  const overLimit = Boolean(limit && picked.length > limit);
  useEffect(() => {
    if (!open || multiple || !selectedId || !current || current.id !== selectedId) return;
    if (messageType && current.type !== messageType) return;
    if (appliedSelection.current === selectedId) return;
    appliedSelection.current = selectedId;
    setPicked([current]);
  }, [current, messageType, multiple, open, selectedId]);
  useEffect(() => {
    if (!open || !multiple || userEdited.current) return;
    if (appliedSelection.current === seedKey) return;
    if (!seedQuery.isSuccess && !seedQuery.isError) return;
    const found = new Map((seedQuery.data ?? []).map((row) => [row.id, row]));
    const rows = seedIds.flatMap((id) => {
      const row = found.get(id);
      if (row) return [row];
      if (!seedQuery.isError) return [];
      return [{ id, remark: "", prompt: "", keywords: "", kind: "message" as const, type: "text", content: null, updatedAt: "" }];
    });
    appliedSelection.current = seedKey;
    setPicked(rows);
  }, [multiple, open, seedIds, seedKey, seedQuery.data, seedQuery.isError, seedQuery.isSuccess]);
  const changeSelection = (updater: Updater<RowSelectionState>) => {
    if (multiple && seedIds.length > 0 && appliedSelection.current !== seedKey) return;
    if (multiple) userEdited.current = true;
    else appliedSelection.current = selectedId ?? "";
    const nextRows = typeof updater === "function" ? updater(rowSelection) : updater;
    if (!multiple) {
      const id = Object.keys(nextRows).find((key) => nextRows[key]);
      if (!id) {
        setPicked([]);
        return;
      }
      const row = items.find((item) => item.id === id) ?? (current?.id === id ? current : undefined);
      setPicked(row ? [row] : []);
      return;
    }
    setPicked((currentRows) => {
      const pageIds = new Set(items.map((item) => item.id));
      const kept = currentRows.filter((row) => !pageIds.has(row.id) || nextRows[row.id]);
      const known = new Set(kept.map((row) => row.id));
      const added = items.filter((item) => nextRows[item.id] && !known.has(item.id));
      const room = limit === undefined ? added.length : Math.max(0, limit - kept.length);
      return [...kept, ...added.slice(0, room)];
    });
  };
  const blocked = !siteId ? "Site could not be loaded" : msg("Select a type first.");
  const canCreate = Boolean(siteId && (messageType || !requireType));
  return (
    <>
      <PageSheet
        open={open}
        agentClose={{ blocked: () => picked.some(({ id }) => multiple ? !seedIds.includes(id) : id !== selectedId)
          || (multiple && userEdited.current && picked.length !== seedIds.length) ? "unsaved_form_draft" : undefined }}
        onOpenChange={onOpenChange}
        size="browser"
        title={library ? t("Select entry") : t("Select message")}
        description={
          library
            ? t("Choose up to {limit} corpus entries or messages. Only the prompt is added to the initial context. Keywords stay on the entry for search.", { limit: limit ?? 20 })
            : multiple
              ? t("Choose up to {limit} messages. Expand a row to preview it the same way as the message list.", { limit: limit ?? 20 })
              : messageType
                ? t("Choose a {messageType} message. Expand a row to preview it the same way as the message list.", { messageType: messageType })
                : t("Choose a message. Expand a row to preview it the same way as the message list.")
        }
        bodyClassName="flex flex-col gap-4 px-4"
        footerClassName="justify-end"
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("Cancel")}</Button>
            <Button
              type="button"
              disabled={seedPending || overLimit || !picked.length}
              onClick={() => {
                if (multiple) {
                  onSelectMany?.(picked.map((row) => row.id));
                  return;
                }
                const id = picked[0]?.id;
                if (!id) return;
                onSelect(id);
              }}
            >
              {picked.length
                ? t("Confirm selection ({count})", { count: picked.length })
                : t("Confirm selection")}
            </Button>
          </>
        )}
      >
        {ready ? (
          <AppDataView<PickerFilters, ChatLibraryRow>
            key={session}
            className="min-w-0"
            initialFilterVisible={false}
            filterForm={{
              urlQuery: false,
              schema: pickerFilters,
              defaultValues: filters,
              fields: queryFields,
              layout: { columns: messageType ? 1 : library ? { base: 1, md: 3 } : { base: 1, md: 2 }, maxWidth: "full" },
              onSubmit: async (values) => {
                const next = pickerTypeFits(values.kind, values.type) ? values : { ...values, type: "" as const };
                setFilters(next);
                setFilterKind(next.kind);
                setPage(1);
              },
              onValuesChange: (values, form) => {
                if (!library || values.kind === filterKind) return;
                setFilterKind(values.kind);
                if (values.type && !pickerTypeFits(values.kind, values.type)) form.setValue("type", "");
              },
              onReset: () => {
                setFilters(emptyPickerFilters);
                setFilterKind("all");
                setPage(1);
              },
            }}
            toolbar={{
              showFilterToggle: true,
              filterCount: [keyword, library && filters.kind !== "all" ? filters.kind : "", messageType ? "" : filters.type].filter(Boolean).length,
              leftActions: canCreate ? [{
                key: "add-message",
                label: library ? "Add entry" : "Add message",
                icon: <Plus className="size-4" />,
                variant: "default",
                onClick: () => setCreateOpen(true),
              }] : [],
              right: (
                <AppDataViewOptions<ChatLibraryRow>
                  columns={columns}
                  columnVisibility={columnVisibility}
                  columnOrder={columnOrder}
                  onColumnVisibilityChange={setColumnVisibility}
                  onColumnOrderChange={setColumnOrder}
                />
              ),
            }}
            table={{
              data: items,
              columns,
              getRowId: (row) => row.id,
              isLoading: list.isLoading,
              isError: list.isError && list.data === undefined,
              errorMessage: toErrorMessage(list.error, msg("Unable to load messages.")),
              emptyMessage: library ? "No entries" : "No messages",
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
              expandable: {
                expanded,
                onExpandedChange: setExpanded,
                getRowCanExpand: () => true,
                renderExpandedContent: (row) => row.kind === "knowledge"
                  ? <ChatLibraryKnowledgePreview row={row} />
                  : <ChatMessagePreview siteId={siteId!} id={row.id} updatedAt={row.updatedAt} />,
              },
            }}
            pagination={{
              total,
              selectedCount: picked.length,
              page: visiblePage,
              totalPages,
              pageSize,
              pageSizeOptions: [...chatPageSizeOptions],
              onPageChange: setPage,
              onPageSizeChange: (value) => {
                setPageSize(value);
                setPage(1);
              },
            }}
          />
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">{blocked}</p>
        )}
      </PageSheet>
      {canCreate && siteId ? (
        <ChatMessageSheet
          open={createOpen}
          onOpenChange={setCreateOpen}
          siteId={siteId}
          fixedKind={library ? undefined : "message"}
          initialKind={library && filters.kind !== "all" ? filters.kind : undefined}
          initialType={messageType}
          onSaved={(saved) => {
            if (!library && saved.kind !== "message") return;
            if (messageType && saved.type !== messageType) return;
            if (!multiple) {
              onSelect(saved.id);
              return;
            }
            setPicked((currentRows) => {
              if (currentRows.some((row) => row.id === saved.id)) return currentRows;
              if (limit !== undefined && currentRows.length >= limit) return currentRows;
              return [...currentRows, {
                id: saved.id,
                remark: "",
                prompt: "",
                keywords: "",
                kind: saved.kind,
                type: saved.type,
                content: null,
                updatedAt: new Date().toISOString(),
              }];
            });
          }}
        />
      ) : null}
    </>
  );
}

type MessageSummary = { title: string; description?: string; updatedAt: string; row?: ChatLibraryRow };

function messageSummary(row: ChatLibraryRow | undefined, fallback: string, library = false): MessageSummary {
  if (!row) return { title: fallback, updatedAt: "" };
  const prompt = row.prompt.trim();
  const typeLabel = t(chatMessageTypeLabel(row.type));
  return {
    title: row.keywords || fallback,
    description: library ? (prompt || typeLabel) : typeLabel,
    updatedAt: row.updatedAt,
    row,
  };
}

function GreetingMessageCard({
  id,
  index,
  siteId,
  summary,
  disabled,
  sortable,
  itemLabel,
  onRemove,
}: {
  id: string;
  index: number;
  siteId?: string;
  summary: MessageSummary;
  disabled: boolean;
  sortable: boolean;
  itemLabel: string;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const dragDisabled = disabled || !sortable;
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: dragDisabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={cn("w-full min-w-0", isDragging && "rounded-lg border border-dashed border-primary/40 bg-muted/40")}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <Card className={cn("w-full min-w-0 gap-0 rounded-lg py-0", isDragging && "invisible")}>
        <CardHeader className="items-center px-2.5 py-2" style={{ gridTemplateRows: "auto", rowGap: 0 }}>
          <div className="flex min-w-0 self-center items-center gap-2">
            <div className="min-w-0">
              <CardTitle className="truncate text-sm">{summary.title}</CardTitle>
              {summary.description ? (
                <CardDescription className="truncate text-xs">{summary.description}</CardDescription>
              ) : null}
            </div>
          </div>
          <CardAction className="row-span-1 flex self-center items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={expanded}
              aria-label={expanded ? t("Hide content") : t("Show content")}
              disabled={!siteId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? <Eye /> : <EyeClosed />}
            </Button>
            <SummaryListItemActions
              disabled={disabled}
              canCopy={false}
              canEdit={false}
              canDelete
              onDelete={onRemove}
            />
            <Button
              ref={setActivatorNodeRef}
              type="button"
              variant="ghost"
              size="xs"
              disabled={dragDisabled}
              aria-label={t("Reorder {item} {position}", { item: t(itemLabel), position: index + 1 })}
              className="touch-none cursor-grab active:cursor-grabbing disabled:cursor-default"
              {...attributes}
              {...listeners}
            >
              <GripVertical />
            </Button>
          </CardAction>
        </CardHeader>
        {expanded && siteId ? (
          <div className="w-full min-w-0 overflow-hidden px-2.5 pb-2.5">
            {summary.row?.kind === "knowledge" ? (
              <ChatLibraryKnowledgePreview row={summary.row} />
            ) : (
              <ChatMessagePreview siteId={siteId} id={id} updatedAt={summary.updatedAt} />
            )}
          </div>
        ) : null}
      </Card>
    </div>
  );
}

function GreetingMessageOverlay({ summary }: { summary: MessageSummary }) {
  return (
    <Card className="pointer-events-none gap-0 rounded-lg py-0 shadow-lg ring-1 ring-primary/20">
      <CardHeader className="items-center px-2.5 py-2" style={{ gridTemplateRows: "auto", rowGap: 0 }}>
        <div className="flex min-w-0 self-center items-center gap-2">
          <div className="min-w-0">
            <CardTitle className="truncate text-sm">{summary.title}</CardTitle>
            {summary.description ? (
              <CardDescription className="truncate text-xs">{summary.description}</CardDescription>
            ) : null}
          </div>
        </div>
        <CardAction className="row-span-1 flex self-center items-center">
          <Button type="button" variant="ghost" size="xs" tabIndex={-1} className="cursor-grabbing">
            <GripVertical />
          </Button>
        </CardAction>
      </CardHeader>
    </Card>
  );
}

export function ChatMessagesControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const { control, setValue } = useFormContext<TValues>();
  const siteId = useCmsFormSiteId();
  const [open, setOpen] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<number | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const library = fieldSchema.props?.library === true;
  const selected: unknown = useWatch({ control, name: schema.name });
  const ids = Array.isArray(selected) ? selected.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
  const key = ids.join("\n");
  const unique = useMemo(() => [...new Set(key.split("\n").filter(Boolean))], [key]);
  const resolveKind = library ? undefined : "message" as const;
  const resolved = useResolvedIds({
    scope: chatMessageResolveScope(resolveKind),
    ids: unique,
    enabled: Boolean(siteId) && unique.length > 0,
    load: loadChatMessages(siteId ?? "", resolveKind),
    idOf: (row) => row.id,
  });
  const summaries = new Map<string, MessageSummary>();
  for (const row of resolved.data ?? []) {
    summaries.set(row.id, messageSummary(row, t(library ? "Entry" : "Message"), library));
  }
  const limit = typeof fieldSchema.props?.limit === "number" ? fieldSchema.props.limit : 20;
  const remaining = Math.max(0, limit - ids.length);
  const itemLabel = typeof fieldSchema.props?.itemLabel === "string" ? fieldSchema.props.itemLabel : msg("Greeting");
  const write = (next: readonly string[]) => {
    setValue(schema.name, [...next] as TValues[typeof schema.name], { shouldDirty: true, shouldValidate: true });
  };
  const summaryOf = (id: string) => summaries.get(id) ?? { title: t(library ? "Entry" : "Message"), updatedAt: "" };
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveDragId(null);
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0 || from === to) return;
    write(arrayMove(ids, from, to));
  };
  return (
    <FormField
      control={control}
      name={schema.name}
      render={() => (
        <FormItem>
          <FormFieldHeader
            label={schema.label ?? t("Messages")}
            required={schema.required}
            description={fieldSchema.description}
            trailing={remaining > 0 ? (
              <LabelIconTooltip label={t("Add")}>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  disabled={disabled || !siteId}
                  aria-label={t("Add")}
                  onClick={() => setOpen(true)}
                >
                  <Plus />
                </Button>
              </LabelIconTooltip>
            ) : null}
          />
          <FormFieldBody>
            {ids.length > 0 ? (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={({ active }: DragStartEvent) => setActiveDragId(String(active.id))}
                onDragEnd={handleDragEnd}
                onDragCancel={() => setActiveDragId(null)}
              >
                <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                  <div className="w-full min-w-0 space-y-2">
                    {ids.map((id, index) => (
                      <GreetingMessageCard
                        key={id}
                        id={id}
                        index={index}
                        siteId={siteId}
                        summary={summaryOf(id)}
                        disabled={disabled}
                        sortable={ids.length > 1}
                        itemLabel={itemLabel}
                        onRemove={() => setPendingRemove(index)}
                      />
                    ))}
                  </div>
                </SortableContext>
                <DragOverlay>
                  {activeDragId ? <GreetingMessageOverlay summary={summaryOf(activeDragId)} /> : null}
                </DragOverlay>
              </DndContext>
            ) : (
              <div className="rounded-lg border border-dashed p-6 text-center">
                <p className="text-sm text-muted-foreground">
                  {fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("No messages yet.")}
                </p>
              </div>
            )}
            <FormMessage />
          </FormFieldBody>
          <AlertDialog open={pendingRemove !== null} onOpenChange={(next) => !next && setPendingRemove(null)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Delete {label}?", { label: t(itemLabel) })}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("This item will be removed from the form value. This action cannot be undone.")}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel type="button">{t("Cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    if (pendingRemove === null) return;
                    write(ids.filter((_, index) => index !== pendingRemove));
                    setPendingRemove(null);
                  }}
                >
                  {t("Delete")}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <ChatMessagePicker
            open={open}
            siteId={siteId}
            multiple
            library={library}
            selectedIds={ids}
            limit={limit}
            onOpenChange={setOpen}
            onSelect={() => undefined}
            onSelectMany={(next) => {
              const chosen = new Set(next);
              const kept = ids.filter((id) => chosen.has(id));
              const added = next.filter((id) => !ids.includes(id));
              const merged = [...kept, ...added].slice(0, limit);
              if (merged.join("\n") !== ids.join("\n")) write(merged);
              setOpen(false);
            }}
          />
        </FormItem>
      )}
    />
  );
}
