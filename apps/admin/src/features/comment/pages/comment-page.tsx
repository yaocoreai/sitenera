import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { commentApi, type CommentItem, type CommentItemPage, type CommentMark } from "@admin/api/modules/comment";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  useCmsColumnLabels,
  useCmsSite,
} from "@admin/features/cms/public";
import {
  commentAssociationFields,
  commentFilterDefaults,
  commentFilterSchema,
  type CommentFilterValues,
} from "../components/comment-association";
import { createCommentColumns } from "../components/comment-columns";
import { CommentMarkSummary } from "../components/comment-mark-summary";
import { CommentComposer, type CommentComposeParent } from "../components/comment-compose";
import { useCommentModeration } from "../components/comment-moderation";
import { CommentReplies } from "../components/comment-replies";
import { reportCommentError } from "../components/comment-feedback";
import { commentTargetValues } from "../components/comment-target";
import {
  COMMENT_ITEMS_MENU_NODE_KEY,
  commentAuthorKinds,
  commentDefaultPageSize,
  commentItemsQueryKey,
  commentItemStates,
  commentMarkActions,
  commentMarkFilterOptions,
  commentPageSizeOptions,
  commentRootListInput,
  commentTargetFromAssociation,
  toErrorMessage,
} from "../lib/comment-admin";
import { t, msg } from "@admin/common/i18n";


type Filters = CommentFilterValues;

function optionLabel(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export default function CommentPage() {
  const confirm = useConfirm();
  const client = useQueryClient();
  const { activeSite: site, isLoading, error } = useCmsSite();
  const [filters, setFilters] = useState(commentFilterDefaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(commentDefaultPageSize);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [composer, setComposer] = useState<{ parent: CommentComposeParent | null } | null>(null);
  const target = commentTargetFromAssociation(filters);
  const listed = target
    ? commentRootListInput({
      targetType: target.targetType,
      targetId: target.targetId,
      state: filters.state,
      mark: filters.mark,
      authorKind: filters.authorKind,
      page,
      pageSize,
    })
    : { ok: false as const, message: msg("Select a module entry.") };
  const queryKey = useMemo(
    () => commentItemsQueryKey(listed.ok ? listed.input : { invalid: true }),
    [
      listed.ok,
      page,
      pageSize,
      filters.association,
      filters.entry?.id,
      filters.entry?.reference,
      filters.state,
      filters.mark,
      filters.authorKind,
      target?.targetType,
      target?.targetId,
    ],
  );
  const {
    isLocked,
    markRows,
    moderateRows,
    pending,
    removeRows,
    reset,
    retain,
    rowSelection,
    run,
    selection,
    tableSelection,
  } = useCommentModeration(queryKey);
  const list = useQuery({
    queryKey,
    queryFn: () => {
      if (!listed.ok) throw new Error(listed.message);
      return commentApi.comments.list(listed.input);
    },
    enabled: Boolean(site?.id) && listed.ok,
  });
  const rows = listed.ok ? list.data?.items ?? [] : [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id]),
    [rowSelection, rows],
  );
  const columnValues = useMemo(() => commentTargetValues(rows), [rows]);
  const resolved = useCmsColumnLabels(columnValues);
  useEffect(() => {
    reset();
    setPage(1);
  }, [reset, site?.id]);
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const hideAssociations = useCallback((targets: readonly CommentItem[], visibility: "visible" | "hidden") => {
    if (!targets.length || isLocked()) return;
    const threads = new Map<string, CommentItem>();
    for (const row of targets) {
      if (row.threadVisibility === visibility) continue;
      if (!threads.has(row.threadId)) threads.set(row.threadId, row);
    }
    const items = [...threads.values()];
    if (!items.length) {
      toast.message(visibility === "hidden" ? t("No associations were hidden") : t("No associations were shown"));
      return;
    }
    const hiding = visibility === "hidden";
    void run({
      items,
      confirm: hiding
        ? () => confirm({
          title: items.length === 1 ? msg("Hide this association?") : msg("Hide selected associations?"),
          description: items.length === 1
            ? msg("Visitors will not see any comments on this site or module entry until you show the association again.")
            : t("Hide comments on {length} associations? Visitors will not see them until you show each association again.", { length: items.length }),
          confirmText: "Hide",
        })
        : undefined,
      prepare: (pendingRows) => {
        const latest = client.getQueryData<CommentItemPage>(queryKey)?.items;
        return pendingRows.flatMap((item) => {
          const row = latest?.find((candidate) => candidate.threadId === item.threadId) ?? item;
          return row.threadRevision ? [row] : [];
        });
      },
      execute: async (row) => {
        await commentApi.threads.update({
          threadId: row.threadId,
          visibility,
          expectedRevision: row.threadRevision ?? 0,
        });
        return row.threadId;
      },
      onSettled: async (ids, failure) => {
        if (ids.length) {
          toast.success(ids.length === 1
            ? t(hiding ? msg("Association hidden") : msg("Association shown"))
            : t(hiding ? "{count} associations hidden" : "{count} associations shown", { count: ids.length }));
        }
        if (failure) reportCommentError(failure.error, msg("Could not update the association"));
        else if (!ids.length) toast.message(hiding ? t("No associations were hidden") : t("No associations were shown"));
        try {
          await client.invalidateQueries({ queryKey: commentItemsQueryKey() });
        } catch {
          // Updated rows stay selected until the list reloads.
        }
      },
    });
  }, [client, confirm, isLocked, queryKey, run]);
  const columns = useMemo(
    () => createCommentColumns({
      labels: resolved.labels,
      previews: resolved.previews,
      actionsDisabled: pending,
      onReply: (row) => setComposer({ parent: { id: row.id, authorName: row.authorName, rootId: row.id, rootAuthorName: row.authorName } }),
      onMark: (row, mark) => markRows([row], mark),
      onModerate: (row, state) => moderateRows([row], state),
      onRemove: (row) => removeRows([row]),
      onToggleAssociation: (row) => hideAssociations([row], row.threadVisibility === "hidden" ? "visible" : "hidden"),
    }),
    [hideAssociations, markRows, moderateRows, pending, removeRows, resolved.labels, resolved.previews],
  );
  const filterFields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      ...commentAssociationFields<Filters>(),
      {
        name: "state",
        label: "State",
        type: "select",
        options: [
          { label: msg("All states"), value: "all" },
          ...commentItemStates.map((value) => ({ label: value === "deleted" ? "Removed" : optionLabel(value), value })),
        ],
        props: { clearable: false },
      },
      {
        name: "mark",
        label: "Mark",
        type: "select",
        options: commentMarkFilterOptions(),
        props: { clearable: false },
      },
      {
        name: "authorKind",
        label: "Author",
        type: "select",
        options: [
          { label: msg("All authors"), value: "all" },
          ...commentAuthorKinds.map((value) => ({ label: optionLabel(value), value })),
        ],
        props: { clearable: false },
      },
    ],
    [],
  );
  const filterCount = [
    filters.association !== "all" ? filters.association : "",
    filters.state !== "all" ? filters.state : "",
    filters.mark !== "all" ? filters.mark : "",
    filters.authorKind !== "all" ? filters.authorKind : "",
  ].filter(Boolean).length;
  const applyFilters = (next: Filters) => {
    if (isLocked()) return;
    setFilters(next);
    reset();
    setPage(1);
  };
  return (
    <AccessPageGuard nodeKey={COMMENT_ITEMS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Comments")}
          description={t("Newest top-level comments. Open a row for replies. Hiding an association hides all of its comments.")}
        />
        {!site ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
          </div>
        ) : (
          <>
          <CommentMarkSummary
            marks={listed.ok ? list.data?.marks : undefined}
            scope={JSON.stringify([
              site.id,
              filters.association,
              filters.entry?.id ?? "",
              filters.entry?.reference ?? "",
              filters.state,
              filters.authorKind,
            ])}
            active={filters.mark === "all" ? "" : filters.mark as CommentMark}
            disabled={pending}
            onSelect={(next) => {
              if (isLocked()) return;
              setFilters((current) => ({ ...current, mark: current.mark === next ? "all" : next }));
              reset();
              setPage(1);
            }}
          />
          <AppDataView<Filters, CommentItem>
            className="w-full min-w-0"
            filterForm={{
              urlQuery: false,
              schema: commentFilterSchema,
              defaultValues: filters,
              fields: filterFields,
              layout: { columns: { base: 1, md: 3 }, maxWidth: "full" },
              disabled: pending,
              onSubmit: async (values) => {
                applyFilters(values);
              },
              onReset: () => {
                applyFilters(commentFilterDefaults);
              },
            }}
            toolbar={{
              showFilterToggle: true,
              filterCount,
              leftActions: [
                { key: "add", label: "Add comment", variant: "default", onClick: () => setComposer({ parent: null }) },
              ],
              selection: selection(selectedRows.length, [
                ...commentMarkActions("comments", (mark) => markRows(selectedRows, mark)),
                { key: "hide", label: "Hide", onClick: () => moderateRows(selectedRows, "hidden") },
                { key: "show", label: "Show", onClick: () => moderateRows(selectedRows, "visible") },
                { key: "hide-association", label: "Hide association", onClick: () => hideAssociations(selectedRows, "hidden") },
                { key: "show-association", label: "Show association", onClick: () => hideAssociations(selectedRows, "visible") },
                { key: "remove", label: "Remove", variant: "destructive", onClick: () => removeRows(selectedRows) },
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
              emptyMessage: filterCount > 0 ? msg("No comments match this filter.") : msg("No comments yet."),
              isLoading: list.isLoading,
              isError: !listed.ok || (list.isError && list.data === undefined),
              errorMessage: !listed.ok ? listed.message : toErrorMessage(list.error, msg("Could not load comments.")),
              columnVisibility,
              onColumnVisibilityChange: setColumnVisibility,
              columnOrder,
              onColumnOrderChange: setColumnOrder,
              enableRowSelection: true,
              ...tableSelection,
              expandable: {
                expandOnRowClick: true,
                renderExpandedContent: (row) => (
                  <CommentReplies root={{ id: row.id, authorName: row.authorName, rootId: row.id, rootAuthorName: row.authorName }} />
                ),
              },
            }}
            pagination={{
              total,
              selectedCount: selectedRows.length,
              page,
              totalPages,
              pageSize,
              pageSizeOptions: [...commentPageSizeOptions],
              isLocked,
              onPageChange: (value) => {
                if (value === page) return;
                setPage(value);
                reset();
              },
              onPageSizeChange: (value) => {
                if (value === pageSize) return;
                setPageSize(value);
                setPage(1);
                reset();
              },
            }}
          />
          </>
        )}
        {site && composer ? (
          <CommentComposer
            open
            parent={composer.parent}
            onOpenChange={(open) => {
              if (!open) setComposer(null);
            }}
          />
        ) : null}
      </div>
    </AccessPageGuard>
  );
}
