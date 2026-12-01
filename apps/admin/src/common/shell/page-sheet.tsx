import type { ComponentProps, ReactNode } from "react";
import type { PanelCloseOptions } from "@admin/common/agent/modal";

import { formFooterActionClass } from "@admin/common/form/form-size";
import {
  BROWSER_SHEET_CONTENT_CLASS,
  EDITOR_SHEET_CONTENT_CLASS,
  FORM_SHEET_CONTENT_CLASS,
} from "@admin/common/ui/dialog-sizes";
import { useUiNode } from "@admin/common/i18n";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@admin/common/ui/sheet";
import { cn } from "@admin/common/utils/style";

const sizeClassName = {
  form: FORM_SHEET_CONTENT_CLASS,
  editor: EDITOR_SHEET_CONTENT_CLASS,
  browser: BROWSER_SHEET_CONTENT_CLASS,
} as const;

export type PageSheetSize = keyof typeof sizeClassName;

type SheetContentProps = ComponentProps<typeof SheetContent>;

export function PageSheet({
  open,
  onOpenChange,
  agentLabel,
  agentClose = {},
  modal = true,
  title,
  description,
  children,
  footer,
  headerExtra,
  size = "form",
  side = "right",
  className,
  bodyClassName,
  footerClassName,
  headerClassName,
  showCloseButton = true,
  showOverlay = true,
  ...contentProps
}: {
  open: boolean;
  agentLabel?: string;
  agentClose?: PanelCloseOptions | false;
  modal?: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  headerExtra?: ReactNode;
  size?: PageSheetSize;
  side?: NonNullable<SheetContentProps["side"]>;
  className?: string;
  bodyClassName?: string;
  footerClassName?: string;
  headerClassName?: string;
  showCloseButton?: boolean;
  showOverlay?: boolean;
} & Omit<
  SheetContentProps,
  "className" | "children" | "side" | "showCloseButton" | "showOverlay" | "title"
>) {
  const titleText = useUiNode(title);
  const descriptionText = useUiNode(description);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} agentLabel={agentLabel ?? (typeof titleText === "string" ? titleText : undefined)}
      agentClose={agentClose || undefined} modal={modal}>
      <SheetContent
        side={side}
        showCloseButton={showCloseButton}
        showOverlay={showOverlay}
        className={cn("overflow-hidden", sizeClassName[size], className)}
        {...(!description ? { "aria-describedby": undefined } : {})}
        {...contentProps}
      >
        <SheetHeader className={cn("shrink-0 pr-8", headerClassName)}>
          <SheetTitle>{titleText}</SheetTitle>
          {description ? (
            <SheetDescription>{descriptionText}</SheetDescription>
          ) : null}
          {headerExtra}
        </SheetHeader>
        <div className={cn("min-h-0 w-full flex-1 overflow-y-auto", bodyClassName)}>
          {children}
        </div>
        {footer ? (
          <SheetFooter
            className={cn(
              "shrink-0 flex-row flex-wrap items-center justify-center gap-2 sm:space-x-0",
              formFooterActionClass,
              footerClassName,
            )}
          >
            {footer}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
