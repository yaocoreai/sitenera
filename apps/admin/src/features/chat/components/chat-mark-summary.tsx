import { useRef } from "react";

import type { ChatActivityMarks, ChatMark } from "@admin/api/modules/chat";
import { cn } from "@admin/common/utils/style";
import { chatMarkLabel, chatMarks } from "../lib/chat";
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export function ChatMarkSummary({
  marks,
  scope,
  active,
  disabled = false,
  onSelect,
}: {
  marks: ChatActivityMarks | undefined;
  /** Filters other than the mark. Counts stay visible while only the mark or page changes. */
  scope: string;
  active: ChatMark | "";
  disabled?: boolean;
  onSelect: (mark: ChatMark) => void;
}) {
  const retained = useRef<{ scope: string; marks: ChatActivityMarks } | null>(null);
  if (marks) retained.current = { scope, marks };
  const shown = retained.current?.scope === scope ? retained.current.marks : undefined;
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-3">
        {chatMarks.map((mark) => {
          const selected = active === mark;
          const count = shown?.[mark];
          const label = t(chatMarkLabel(mark));
          return (
            <button
              key={mark}
              type="button"
              aria-pressed={selected}
              aria-label={count == null ? t("{label}. Show these rows.", { label: label }) : t("{label}, {count}. Show these rows.", { label: label, count: count })}
              disabled={disabled}
              onClick={() => onSelect(mark)}
              className={cn(
                "rounded-lg border bg-card p-4 text-left transition-colors disabled:opacity-60",
                selected ? "border-primary bg-primary/5" : "hover:bg-muted/40",
              )}
            >
              <div className="text-sm text-muted-foreground">{label}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{count == null ? "—" : formatCompactCount(count)}</div>
            </button>
          );
        })}
      </div>
      <p className="text-sm text-muted-foreground">{t("Select a mark to list those rows, then use the selection actions.")}</p>
    </div>
  );
}
