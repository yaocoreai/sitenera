import type { ComponentProps, ReactNode } from "react";
import type { PanelCloseOptions } from "@admin/common/agent/modal";

import { translateNode } from "@admin/common/i18n";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@admin/common/ui/dialog";
import { cn } from "@admin/common/utils/style";

type DialogContentProps = ComponentProps<typeof DialogContent>;

/**
 * Centered page dialog. Same role as `PageSheet`: one place for the
 * title, description, body, and footer of a dialog.
 *
 * Footer actions stack on small screens, with the last action on top,
 * and sit in a row on the right from `sm` up.
 */
export function PageDialog({
  open,
  onOpenChange,
  agentLabel,
  agentClose = {},
  layout = "centered",
  title,
  description,
  children,
  footer,
  headerExtra,
  className,
  bodyClassName,
  footerClassName,
  headerClassName,
  showCloseButton = true,
  ...contentProps
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentLabel?: string;
  agentClose?: PanelCloseOptions | false;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  headerExtra?: ReactNode;
  className?: string;
  bodyClassName?: string;
  footerClassName?: string;
  headerClassName?: string;
  showCloseButton?: boolean;
} & Omit<
  DialogContentProps,
  "className" | "children" | "showCloseButton" | "title"
>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} agentLabel={agentLabel ?? (typeof title === "string" ? title : undefined)}
      agentClose={agentClose || undefined}>
      <DialogContent
        layout={layout}
        showCloseButton={showCloseButton}
        className={cn(
          layout === "centered" && "flex max-h-[calc(100%-2rem)] flex-col",
          className,
        )}
        {...(!description ? { "aria-describedby": undefined } : {})}
        {...contentProps}
      >
        <DialogHeader className={cn("shrink-0 text-left", layout === "preview" && "sr-only", headerClassName)}>
          <DialogTitle>{translateNode(title)}</DialogTitle>
          {description ? (
            <DialogDescription>{translateNode(description)}</DialogDescription>
          ) : null}
          {headerExtra}
        </DialogHeader>
        {layout === "preview" ? children : children ? (
          <div className="-m-1 min-h-0 flex-1 overflow-y-auto p-1">
            <div className={cn(bodyClassName)}>{children}</div>
          </div>
        ) : null}
        {footer ? (
          <DialogFooter className={cn("shrink-0", footerClassName)}>
            {footer}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
