import { t, msg } from "@admin/common/i18n";
import * as React from "react";
import { LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { PageSheet } from "@admin/common/shell/page-sheet";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";

interface SheetViewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  side?: "top" | "right" | "bottom" | "left";
  agentClose?: React.ComponentProps<typeof PageSheet>["agentClose"];

  // States
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  isEmpty?: boolean;

  // Customization
  emptyIcon?: LucideIcon;
  emptyTitle?: string;
  emptyDescription?: string;
  errorTitle?: string;
  loadingLabel?: string;
}

export function SheetView({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
  side = "right",
  agentClose,
  isLoading,
  isError,
  error,
  isEmpty,
  emptyIcon,
  emptyTitle = "No data",
  emptyDescription,
  errorTitle = msg("Failed to load"),
  loadingLabel = "Loading...",
}: SheetViewProps) {
  const getErrorMessage = (err: unknown) => {
    if (err instanceof Error) return t(err.message);
    if (typeof err === "string") return t(err);
    return t("Try again later");
  };

  const renderContent = () => {
    if (isError) {
      return (
        <div className="flex h-full min-h-[400px] items-center justify-center p-6">
          <Empty className="border-none">
            <EmptyHeader>
              <EmptyMedia variant="error">
                <TriangleAlert className="size-5" />
              </EmptyMedia>
              <EmptyTitle>{t(errorTitle)}</EmptyTitle>
              <EmptyDescription>{getErrorMessage(error)}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      );
    }

    if (isLoading && !isEmpty) {
      return (
        <div className="flex h-full min-h-[400px] flex-col items-center justify-center gap-3 p-12 text-sm text-muted-foreground">
          <LoaderCircle className="size-6 animate-spin" />
          <p>{t(loadingLabel)}</p>
        </div>
      );
    }

    if (isEmpty) {
      const Icon = emptyIcon;
      return (
        <div className="flex h-full min-h-[400px] items-center justify-center p-6">
          <Empty className="border-none">
            <EmptyHeader>
              {Icon && (
                <EmptyMedia variant="icon">
                  <Icon className="size-5" />
                </EmptyMedia>
              )}
              <EmptyTitle>{t(emptyTitle)}</EmptyTitle>
              {emptyDescription && (
                <EmptyDescription>{t(emptyDescription)}</EmptyDescription>
              )}
            </EmptyHeader>
          </Empty>
        </div>
      );
    }

    return <div className="px-4 pb-6">{children}</div>;
  };

  return (
    <PageSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      side={side}
      agentClose={agentClose}
      className={className}
    >
      {renderContent()}
    </PageSheet>
  );
}
