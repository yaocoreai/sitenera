import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import type { FormObjectSummaryValue } from "../types";
import { LabelIconTooltip } from "../label-icon-tooltip";
import { ObjectSummaryMedia, SummaryLine } from "../object/object-summary-media";
import { Button } from "@admin/common/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { cn } from "@admin/common/utils/style";

export function ArrayListCard({ summary, fallbackAlt, className, onEdit, children }: {
  summary: FormObjectSummaryValue;
  fallbackAlt: string;
  className?: string;
  onEdit?: () => void;
  children: ReactNode;
}) {
  return (
    <Card className={cn("gap-0 select-none rounded-lg py-0", onEdit && "cursor-pointer", className)} onDoubleClick={onEdit}>
      <CardHeader
        className="items-center px-2.5 py-2"
        style={{ gridTemplateRows: "auto", rowGap: 0 }}
      >
        <div className="flex min-w-0 self-center items-center gap-2">
          <ObjectSummaryMedia
            image={summary.image}
            icon={summary.icon}
            media={summary.media}
            fallbackAlt={fallbackAlt}
          />
          <div className="min-w-0">
            <CardTitle className="min-w-0 text-sm">
              <SummaryLine className="truncate">{summary.title}</SummaryLine>
            </CardTitle>
            {summary.description ? (
              <CardDescription className="min-w-0 text-xs">
                <SummaryLine className="truncate">{summary.description}</SummaryLine>
              </CardDescription>
            ) : null}
          </div>
        </div>
        <CardAction
          className="row-span-1 flex self-center items-center gap-1"
          onClick={onEdit ? (event) => event.stopPropagation() : undefined}
          onDoubleClick={onEdit ? (event) => event.stopPropagation() : undefined}
        >
          {children}
        </CardAction>
      </CardHeader>
    </Card>
  );
}

export function ArrayAddButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return (
    <LabelIconTooltip label={label}>
      <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={label} onClick={onClick}>
        <Plus />
      </Button>
    </LabelIconTooltip>
  );
}

export function ArrayEmptyState({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed p-6 text-center"><p className="text-sm text-muted-foreground">{children}</p></div>;
}
