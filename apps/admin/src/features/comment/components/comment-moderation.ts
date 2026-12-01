import { useCallback } from "react";
import type { QueryKey } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { commentApi, type CommentItem, type CommentItemPage, type CommentMark } from "@admin/api/modules/comment";
import { latestListedRows, useAppDataBatch } from "@admin/common/data";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { reportCommentError } from "./comment-feedback";
import { commentItemsQueryKey, commentMarkLabel } from "../lib/comment-admin";
import { t, msg } from "@admin/common/i18n";


export function useCommentModeration(queryKey: QueryKey) {
  const confirm = useConfirm();
  const client = useQueryClient();
  const batch = useAppDataBatch();
  const { dropIds, isLocked, run } = batch;
  const refresh = useCallback(async () => {
    try {
      await client.invalidateQueries({ queryKey: commentItemsQueryKey() });
    } catch {
      // Updated rows stay selected until the list reloads.
    }
  }, [client]);
  const listedRows = useCallback((items: readonly CommentItem[]) => latestListedRows(
    client.getQueryData<CommentItemPage>(queryKey)?.items,
    items,
  ).filter((row) => row.state !== "deleted"), [client, queryKey]);

  const markRows = useCallback((targets: readonly CommentItem[], mark: CommentMark) => {
    if (!targets.length || isLocked()) return;
    const label = t(commentMarkLabel(mark));
    void run({
      items: targets,
      prepare: listedRows,
      execute: async (row) => {
        await commentApi.comments.mark({ commentId: row.id, mark, expectedRevision: row.revision });
        return row.id;
      },
      onSettled: async (ids, failure) => {
        if (ids.length) {
          toast.success(ids.length === 1 ? t("Marked 1 comment as {label}", { label: label }) : t("Marked {length} comments as {label}", { length: ids.length, label: label }));
        }
        if (failure) reportCommentError(failure.error, msg("Could not mark the comment"), refresh);
        else if (!ids.length) toast.message(t("No comments were marked"));
        await refresh();
      },
    });
  }, [isLocked, listedRows, refresh, run]);

  const moderateRows = useCallback((targets: readonly CommentItem[], state: "visible" | "hidden") => {
    if (!targets.length || isLocked()) return;
    const hiding = state === "hidden";
    void run({
      items: targets,
      prepare: listedRows,
      execute: async (row) => {
        await commentApi.comments.moderate({ commentId: row.id, state, expectedRevision: row.revision });
        return row.id;
      },
      onSettled: async (ids, failure) => {
        if (ids.length) {
          toast.success(ids.length === 1
            ? t(hiding ? "1 comment hidden" : "1 comment shown")
            : t(hiding ? "{count} comments hidden" : "{count} comments shown", { count: ids.length }));
        }
        if (failure) reportCommentError(failure.error, msg("Could not update the comment"), refresh);
        else if (!ids.length) toast.message(hiding ? t("No comments were hidden") : t("No comments were shown"));
        await refresh();
      },
    });
  }, [isLocked, listedRows, refresh, run]);

  const removeRows = useCallback((targets: readonly CommentItem[]) => {
    if (!targets.length || isLocked()) return;
    const count = targets.length;
    void batch.run({
      items: targets,
      confirm: () => confirm({
        title: count === 1 ? msg("Remove comment?") : msg("Remove selected comments?"),
        description: count === 1
          ? msg("This clears the comment text and display name. Replies stay in place. Removed text cannot be restored.")
          : t("Remove text from {count} comments? Replies stay in place. Removed text cannot be restored.", { count: count }),
        variant: "destructive",
        confirmText: "Remove",
      }),
      prepare: listedRows,
      execute: async (row) => {
        await commentApi.comments.delete({ commentId: row.id, expectedRevision: row.revision });
        return row.id;
      },
      onSettled: async (ids, failure) => {
        if (ids.length) {
          dropIds(ids);
          toast.success(ids.length === 1 ? t("Comment removed. Replies stay in place.") : t("Removed text from {length} comments", { length: ids.length }));
        }
        if (failure) reportCommentError(failure.error, msg("Could not remove the comment"), refresh);
        else if (!ids.length) toast.message(t("No comments were removed"));
        await refresh();
      },
    });
  }, [confirm, dropIds, isLocked, listedRows, refresh, run]);

  return { ...batch, markRows, moderateRows, removeRows };
}
