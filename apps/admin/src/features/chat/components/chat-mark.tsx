import type { ChatMark } from "@admin/api/modules/chat";
import { Badge } from "@admin/common/ui/badge";
import { DropdownMenuItem } from "@admin/common/ui/dropdown-menu";
import { chatMarkLabel, chatMarks } from "../lib/chat";
import { t } from "@admin/common/i18n";


export function ChatMarkBadge({ mark }: { mark: string }) {
  const variant = mark === "spam" ? "destructive" : mark === "useful" ? "default" : "secondary";
  return <Badge variant={variant}>{t(chatMarkLabel(mark))}</Badge>;
}

export function chatMarkMenuItems(mark: string, onMark: (mark: ChatMark) => void) {
  return chatMarks.map((value) => (
    <DropdownMenuItem key={value} disabled={mark === value} onClick={() => onMark(value)}>
      {t("Mark {mark}", { mark: t(chatMarkLabel(value)) })}
    </DropdownMenuItem>
  ));
}
