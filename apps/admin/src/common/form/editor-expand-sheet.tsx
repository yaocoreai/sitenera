import type { ReactNode } from "react";
import { Maximize2 } from "lucide-react";

import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { Button } from "@admin/common/ui/button";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { t, useUiText } from "@admin/common/i18n";


/** Label-row control, same chrome as the link field add button. */
export function EditorExpandButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const uiText = useUiText();
  const actionLabel = t("Expand {label}", { label: uiText(label) });
  return (
    <LabelIconTooltip label={actionLabel}>
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        disabled={disabled}
        aria-label={actionLabel}
        onClick={onClick}
      >
        <Maximize2 />
      </Button>
    </LabelIconTooltip>
  );
}

/**
 * `children` stays in the form. `sheet` is a second surface mounted only while open.
 */
export function EditorExpandHost({
  open,
  onOpenChange,
  label,
  description,
  children,
  sheet,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  description?: string;
  children: ReactNode;
  sheet: ReactNode;
}) {
  const uiText = useUiText();
  return (
    <>
      {children}
      <PageSheet
        open={open}
        onOpenChange={onOpenChange}
        size="editor"
        title={uiText(label)}
        description={description?.trim() ? uiText(description) : t("Edit {label}.", { label: uiText(label) })}
        bodyClassName="flex flex-col overflow-hidden px-4 pb-4"
      >
        {open ? sheet : null}
      </PageSheet>
    </>
  );
}
