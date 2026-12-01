import { useComponentAgent } from "../agent/components";
import { dataAgent } from "./agent";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { AppDataBatchMenu } from "@admin/common/data/data-batch-menu";
import type { AppDataCursorPaginationProps } from "@admin/common/data/types";
import { Button } from "@admin/common/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/common/ui/select";
import { cn } from "@admin/common/utils/style";
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export function AppDataCursorPagination({
  total,
  page,
  pageSize,
  pageSizeOptions = [10, 20, 50, 100],
  hasNext,
  disabled,
  isLocked,
  selection,
  className,
  onPrevious,
  onNext,
  onPageSizeChange,
}: AppDataCursorPaginationProps) {
  const currentSize = pageSize ?? pageSizeOptions[0] ?? 10;
  const locked = Boolean(isLocked?.());
  const finalPageSizeOptions = pageSizeOptions.includes(currentSize)
    ? pageSizeOptions
    : [...pageSizeOptions, currentSize].sort((a, b) => a - b);
  useComponentAgent("data", () => dataAgent({
    selectedCount: selection?.count,
    cursor: { total, page, hasNext, disabled, pageSize: currentSize, isLocked, onPrevious, onNext, onPageSizeChange },
    pageSizes: onPageSizeChange ? finalPageSizeOptions : undefined,
    batch: selection ? { selection, presentation: "menu" } : undefined,
  }));
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 pb-1 text-sm text-muted-foreground xl:flex-row xl:justify-between",
        className,
      )}
    >
      <div className="flex max-w-full flex-wrap items-center justify-center gap-3">
        {selection ? <AppDataBatchMenu selection={selection} /> : null}
        <span>{total === undefined ? t("Records") : t("{total} records", { total: formatCompactCount(total) })}</span>
        <span>{t("Page {page}", { page })}</span>
      </div>
      <div className="flex max-w-full flex-wrap items-center justify-center gap-3">
        {onPageSizeChange ? (
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{t("Rows per page")}</span>
            <Select
              disabled={locked}
              value={String(currentSize)}
              onValueChange={(value) => { if (!isLocked?.()) onPageSizeChange(Number(value)); }}
            >
              <SelectTrigger size="sm" className="w-[78px] bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent side="top">
                {finalPageSizeOptions.map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={locked || page <= 1 || disabled}
            onClick={() => { if (!isLocked?.()) onPrevious(); }}
          >
            <ChevronLeft className="size-4" />
            <span className="sr-only">{t("Previous page")}</span>
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={locked || !hasNext || disabled}
            onClick={() => { if (!isLocked?.()) onNext(); }}
          >
            <ChevronRight className="size-4" />
            <span className="sr-only">{t("Next page")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
