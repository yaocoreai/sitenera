import { useEffect, useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";

import { commentApi, type CommentItem } from "@admin/api/modules/comment";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import { useCmsSite } from "@admin/features/cms/public";
import { commentMarkActions, commentReplyListKey, toErrorMessage } from "../lib/comment-admin";
import type { CommentComposeParent } from "./comment-compose";
import { createCommentReplyColumns } from "./comment-columns";
import { CommentComposer } from "./comment-compose";
import { useCommentModeration } from "./comment-moderation";
import { msg } from "@admin/common/i18n";

const replyPageSizeOptions = [10, 20, 50] as const;

export function CommentReplies({ root }: { root: CommentComposeParent }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(replyPageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [replyTo, setReplyTo] = useState<CommentComposeParent | null>(null);
  const { activeSite: site } = useCmsSite();
  const queryKey = commentReplyListKey(root.id, page, pageSize);
  const {
    isLocked,
    markRows,
    moderateRows,
    pending,
    removeRows,
    reset,
    retain,
    rowSelection,
    selection,
    tableSelection,
  } = useCommentModeration(queryKey);
  const list = useQuery({
    queryKey,
    queryFn: () => commentApi.comments.list({ rootId: root.id, page, pageSize }),
  });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id]),
    [rowSelection, rows],
  );
  useEffect(() => {
    if (!list.isSuccess || page <= totalPages) return;
    setPage(totalPages);
  }, [list.isSuccess, page, totalPages]);
  useEffect(() => {
    retain(new Set(rows.map((row) => row.id)));
  }, [retain, rows]);
  const columns = useMemo(
    () => createCommentReplyColumns({
      actionsDisabled: pending,
      onReply: (row) => setReplyTo(replyParent(root, row)),
      onMark: (row, mark) => markRows([row], mark),
      onModerate: (row, state) => moderateRows([row], state),
      onRemove: (row) => removeRows([row]),
    }),
    [markRows, moderateRows, pending, removeRows, root],
  );
  return (
    <>
    <AppDataView<Record<string, never>, CommentItem>
      className="w-full min-w-0"
      toolbar={{
        leftActions: [
          {
            key: "add-reply",
            label: msg("Add reply"),
            variant: "default",
            onClick: () => setReplyTo(root),
          },
        ],
        selection: selection(selectedRows.length, [
          ...commentMarkActions("replies", (mark) => markRows(selectedRows, mark)),
          { key: "hide", label: "Hide", onClick: () => moderateRows(selectedRows, "hidden") },
          { key: "show", label: "Show", onClick: () => moderateRows(selectedRows, "visible") },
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
        emptyMessage: msg("No replies"),
        isLoading: list.isLoading,
        isError: list.isError && list.data === undefined,
        errorMessage: toErrorMessage(list.error, msg("Could not load replies.")),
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
        pageSizeOptions: [...replyPageSizeOptions],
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
    {site && replyTo ? (
      <CommentComposer
        open
        parent={replyTo}
        onOpenChange={(open) => {
          if (!open) setReplyTo(null);
        }}
      />
    ) : null}
    </>
  );
}

function replyParent(root: CommentComposeParent, row: CommentItem): CommentComposeParent {
  return {
    id: row.id,
    authorName: row.authorName,
    rootId: root.id,
    rootAuthorName: root.authorName,
  };
}
