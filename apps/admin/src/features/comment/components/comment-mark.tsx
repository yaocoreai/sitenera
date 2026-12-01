import type { CommentMark } from "@admin/api/modules/comment";
import { Badge } from "@admin/common/ui/badge";
import { DropdownMenuItem } from "@admin/common/ui/dropdown-menu";
import { commentMarkLabel, commentMarks } from "../lib/comment-admin";
import { t } from "@admin/common/i18n";


export function CommentMarkBadge({ mark }: { mark: string }) {
  const variant = mark === "spam" ? "destructive" : mark === "useful" ? "default" : "secondary";
  return <Badge variant={variant}>{t(commentMarkLabel(mark))}</Badge>;
}

export function commentMarkMenuItems({
  mark,
  disabled = false,
  onMark,
}: {
  mark: string;
  disabled?: boolean;
  onMark: (mark: CommentMark) => void;
}) {
  return commentMarks.map((value) => (
    <DropdownMenuItem key={value} disabled={disabled || mark === value} onClick={() => onMark(value)}>
      {t("Mark {mark}", { mark: t(commentMarkLabel(value)) })}
    </DropdownMenuItem>
  ));
}
