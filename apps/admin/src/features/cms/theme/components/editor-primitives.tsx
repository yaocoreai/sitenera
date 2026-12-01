import type { ComponentProps, ReactNode } from "react";
import { Hexagon, X } from "lucide-react";
import { t, useUiText, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@admin/common/ui/tooltip";
import { cn } from "@admin/common/utils/style";

function useSidebarText() {
  const uiText = useUiText();
  return (node: ReactNode) => typeof node === "string" ? uiText(node) : node;
}

export function SidebarHeader({
  closeLabel,
  description,
  onClose,
  title,
}: Readonly<{
  closeLabel: string;
  description: ReactNode;
  onClose: () => void;
  title: ReactNode;
}>) {
  const text = useSidebarText();
  return (
    <div className="relative flex flex-col gap-1 border-b px-4 py-4">
      <h2 className="pr-12 font-semibold text-foreground">{text(title)}</h2>
      <p className="pr-12 text-xs text-muted-foreground">{text(description)}</p>
      <Button
        aria-label={t(closeLabel)}
        className="absolute right-4 top-1/2 -translate-y-1/2"
        onClick={onClose}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}

export function SidebarEmptyState({
  className,
  description = msg("No sections found."),
  icon = <Hexagon />,
  title = msg("No Data"),
}: Readonly<{
  className?: string;
  description?: ReactNode;
  icon?: ReactNode;
  title?: ReactNode;
}>) {
  const text = useSidebarText();
  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{text(title)}</EmptyTitle>
        <EmptyDescription>{text(description)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

type TooltipIconButtonProps = Omit<ComponentProps<typeof Button>, "aria-label"> & {
  label: string;
  pressed?: boolean;
};

export function TooltipIconButton({
  children,
  className,
  disabled,
  label,
  pressed,
  size = "icon-xs",
  type = "button",
  variant = "outline",
  ...props
}: Readonly<TooltipIconButtonProps>) {
  const actionLabel = t(label);
  const button = (
    <Button
      aria-label={actionLabel}
      className={cn(pressed && "bg-muted", className)}
      disabled={disabled}
      size={size}
      type={type}
      variant={variant}
      {...props}
    >
      {children}
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? <span className="inline-flex">{button}</span> : button}
      </TooltipTrigger>
      <TooltipContent>{actionLabel}</TooltipContent>
    </Tooltip>
  );
}
