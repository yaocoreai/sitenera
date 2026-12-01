import { format } from "date-fns";
import { MoreHorizontal } from "lucide-react";

import type { CommentItem, CommentMark } from "@admin/api/modules/comment";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import type { CmsColumnLinkPreview } from "@admin/features/cms/public";
import { commentPreviewText } from "../lib/comment-admin";
import { CommentMarkBadge, commentMarkMenuItems } from "./comment-mark";
import { CommentTargetValue } from "./comment-target";
import { t } from "@admin/common/i18n";

type SharedOptions = {
  actionsDisabled?: boolean;
  onReply?: (row: CommentItem) => void;
  onMark: (row: CommentItem, mark: CommentMark) => void;
  onModerate: (row: CommentItem, state: "visible" | "hidden") => void;
  onRemove: (row: CommentItem) => void;
};

type RootOptions = SharedOptions & {
  labels?: ReadonlyMap<string, string>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
  onToggleAssociation: (row: CommentItem) => void;
};

export function createCommentColumns({
  labels,
  previews,
  actionsDisabled = false,
  onReply,
  onMark,
  onModerate,
  onRemove,
  onToggleAssociation,
}: RootOptions): AppTableColumnDef<CommentItem>[] {
  return [
    authorColumn(),
    {
      id: "comment",
      accessorFn: (row) => commentPreviewText(row.body),
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Comment")} />,
      meta: { label: "Comment" },
      cell: ({ row }) => <CommentText row={row.original} />,
    },
    {
      id: "association",
      accessorFn: (row) => row.target?.title || row.targetId || "",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Association")} />,
      meta: { label: "Association" },
      cell: ({ row }) => (
        <div className="min-w-0 max-w-[22rem]">
          <CommentTargetValue row={row.original} labels={labels} previews={previews} />
        </div>
      ),
    },
    {
      id: "discussion",
      accessorFn: (row) => row.threadVisibility ?? "visible",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Discussion")} />,
      meta: { label: "Discussion" },
      cell: ({ row }) => <DiscussionBadge visibility={row.original.threadVisibility} />,
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Received")} />,
      meta: { label: "Received" },
      cell: ({ row }) => format(new Date(row.original.createdAt), "yyyy-MM-dd HH:mm:ss"),
    },
    actionColumn({
      actionsDisabled,
      onReply,
      onMark,
      onModerate,
      onRemove,
      onToggleAssociation,
    }),
  ];
}

export function createCommentReplyColumns(options: SharedOptions): AppTableColumnDef<CommentItem>[] {
  return [
    authorColumn(),
    {
      id: "replyTo",
      accessorFn: (row) => row.replyToName ?? "",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Replied to")} />,
      meta: { label: "Replied to" },
      cell: ({ row }) => <div className="font-medium">{replyTargetName(row.original.replyToName)}</div>,
    },
    {
      id: "comment",
      accessorFn: (row) => commentPreviewText(row.body),
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Comment")} />,
      meta: { label: "Comment" },
      cell: ({ row }) => <CommentText row={row.original} />,
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Received")} />,
      meta: { label: "Received" },
      cell: ({ row }) => format(new Date(row.original.createdAt), "yyyy-MM-dd HH:mm:ss"),
    },
    actionColumn(options),
  ];
}

function actionColumn({
  actionsDisabled = false,
  onReply,
  onMark,
  onModerate,
  onRemove,
  onToggleAssociation,
}: SharedOptions & { onToggleAssociation?: (row: CommentItem) => void }): AppTableColumnDef<CommentItem> {
  return {
    id: "actions",
    header: "Actions",
    enableHiding: false,
    size: 72,
    meta: { pin: "right", label: "Actions" },
    cell: ({ row }) => {
      const item = row.original;
      const removed = item.state === "deleted";
      return (
        <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0" disabled={actionsDisabled}>
                <span className="sr-only">{t("Open comment actions")}</span>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              {onReply ? <DropdownMenuItem onClick={() => onReply(item)}>{t("Reply")}</DropdownMenuItem> : null}
              {onReply ? <DropdownMenuSeparator /> : null}
              {commentMarkMenuItems({ mark: item.mark, disabled: removed, onMark: (mark) => onMark(item, mark) })}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={removed} onClick={() => onModerate(item, item.state === "hidden" ? "visible" : "hidden")}>
                {item.state === "hidden" ? t("Show") : t("Hide")}
              </DropdownMenuItem>
              {onToggleAssociation ? (
                <DropdownMenuItem onClick={() => onToggleAssociation(item)}>
                  {item.threadVisibility === "hidden" ? t("Show association") : t("Hide association")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={removed} onClick={() => onRemove(item)}>
                {t("Remove")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      );
    },
  };
}

function authorColumn(): AppTableColumnDef<CommentItem> {
  return {
    id: "author",
    accessorFn: (row) => `${row.authorName} @${row.authorKind}`,
    size: 240,
    minSize: 240,
    header: ({ column }) => <AppTableColumnHeader column={column} title={t("Author")} />,
    meta: { label: "Author" },
    cell: ({ row }) => <CommentAuthor row={row.original} />,
  };
}

function CommentAuthor({ row }: { row: CommentItem }) {
  const name = row.state === "deleted" || !row.authorName.trim() ? "Removed" : row.authorName.trim();
  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-2 whitespace-nowrap">
        <span className="font-medium">{name}</span>
        <span className="text-xs text-muted-foreground">@{row.authorKind}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <StateBadge state={row.state} />
        <CommentMarkBadge mark={row.mark} />
      </div>
    </div>
  );
}

function replyTargetName(name: string | null) {
  const trimmed = name?.trim() ?? "";
  return trimmed || t("Removed");
}

function CommentText({ row }: { row: CommentItem }) {
  return <div className="line-clamp-2 min-w-0 max-w-[28rem] break-words">{commentBody(row)}</div>;
}

function commentBody(row: CommentItem) {
  if (row.state === "deleted") return t("Removed");
  return commentPreviewText(row.body) || "—";
}

function StateBadge({ state }: { state: string }) {
  const variant = state === "deleted" ? "destructive" : state === "hidden" ? "secondary" : "outline";
  const label = state === "deleted" ? "Removed" : state === "hidden" ? "Hidden" : "Visible";
  return <Badge variant={variant}>{t(label)}</Badge>;
}

function DiscussionBadge({ visibility }: { visibility: string | undefined }) {
  const hidden = visibility === "hidden";
  return <Badge variant={hidden ? "secondary" : "outline"}>{hidden ? t("Hidden") : t("Visible")}</Badge>;
}
