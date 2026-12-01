import type { ReactNode } from "react";

import { t } from "@admin/common/i18n";
import { cn } from "@admin/common/utils/style";

/**
 * Clickable control nested inside `Button`. Do not put `onClick` on lucide SVGs:
 * `Button` sets `[&_svg]:pointer-events-none`, so the icon never receives the event.
 */
export function NestedIconAction({
  label,
  disabled,
  className,
  children,
  onAction,
}: {
  label: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
  onAction: () => void;
}) {
  return (
    <span
      role="button"
      aria-label={t(label)}
      className={cn(
        "inline-flex shrink-0",
        disabled ? "pointer-events-none" : "cursor-pointer",
        className,
      )}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!disabled) onAction();
      }}
    >
      {children}
    </span>
  );
}
