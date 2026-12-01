import type { AppDataToolbarSelectionProps } from "@admin/common/data/types";
import { isBatchActionDisabled, isBatchMenuDisabled } from "./data-batch";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { t } from "@admin/common/i18n";
import type { ReactNode } from "react";

function translatedLabel(label: ReactNode) {
  return typeof label === "string" ? t(label) : label;
}

export function AppDataBatchMenu({
  selection,
  side = "top",
}: {
  selection: AppDataToolbarSelectionProps;
  side?: "top" | "bottom";
}) {
  const actions = selection.actions ?? [];
  if (actions.length === 0) {
    return null;
  }

  const hasSelection = selection.count > 0;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isBatchMenuDisabled(selection)}
        >
          {selection.label ? translatedLabel(selection.label) : t("Batch actions")}
          {hasSelection ? (
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] leading-none text-foreground">
              {selection.count}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={side}>
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.key}
            variant={action.variant === "destructive" ? "destructive" : "default"}
            disabled={isBatchActionDisabled(action, selection.count)}
            onClick={() => void action.onClick?.()}
          >
            {action.icon}
            {translatedLabel(action.label)}
          </DropdownMenuItem>
        ))}
        {selection.onClear ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!hasSelection}
              onClick={() => void selection.onClear?.()}
            >
              {selection.clearLabel ? translatedLabel(selection.clearLabel) : t("Clear selection")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
