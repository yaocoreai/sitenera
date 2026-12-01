import { useComponentAgent } from "../agent/components";
import { dataAgent } from "./agent";
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { AppDataBatchMenu } from '@admin/common/data/data-batch-menu';
import { Button } from '@admin/common/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@admin/common/ui/select';
import { cn } from '@admin/common/utils/style';
import type { AppDataPaginationProps } from '@admin/common/data/types';
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

function resolvePages(page: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  if (page <= 3) {
    return [1, 2, 3, 4, 5, 'ellipsis', totalPages];
  }

  if (page >= totalPages - 2) {
    return [1, 'ellipsis', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }

  return [1, 'ellipsis', page - 1, page, page + 1, 'ellipsis', totalPages];
}

export function AppDataPagination({
  total,
  selectedCount = 0,
  page,
  totalPages,
  pageSize,
  pageSizeOptions = [10, 20, 30, 50],
  isLocked,
  selection,
  className,
  onPageChange,
  onPageSizeChange,
}: AppDataPaginationProps) {
  const safeTotalPages = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotalPages);
  const pages = resolvePages(safePage, safeTotalPages);
  const locked = Boolean(isLocked?.());
  const changePage = (next: number) => {
    if (!isLocked?.()) onPageChange?.(next);
  };

  const currentSize = pageSize ?? pageSizeOptions[0] ?? 10;
  const finalPageSizeOptions = pageSizeOptions.includes(currentSize)
    ? pageSizeOptions
    : [...pageSizeOptions, currentSize].sort((a, b) => a - b);

  useComponentAgent("data", () => dataAgent({
    selectedCount: selection?.count ?? selectedCount,
    pagination: { total, page: safePage, totalPages: safeTotalPages, pageSize: currentSize, isLocked, onPageChange, onPageSizeChange },
    pageSizes: finalPageSizeOptions,
    batch: selection ? { selection, presentation: "menu" } : undefined,
  }));
  return (
    <div
      className={cn(
        'flex flex-col items-center gap-3 pb-1 text-sm text-muted-foreground xl:flex-row xl:justify-between',
        className,
      )}
    >
      <div className='flex max-w-full flex-wrap items-center justify-center gap-3'>
        {selection ? <AppDataBatchMenu selection={selection} /> : null}
        <span>
          {selectedCount > 0
            ? t("Selected {selectedCount} of {total}", { selectedCount: selectedCount, total: total })
            : t("{total} records", { total: formatCompactCount(total) })}
        </span>
        <span>
          {t("Page {page} of {totalPages}", { page: safePage, totalPages: safeTotalPages })}
        </span>
      </div>

      <div className='flex max-w-full flex-wrap items-center justify-center gap-3'>
        <div className='flex items-center gap-2'>
          <span className='text-sm font-medium text-foreground'>{t("Rows per page")}</span>
          <Select
            disabled={locked || !onPageSizeChange}
            value={String(currentSize)}
            onValueChange={(value) => { if (!isLocked?.()) onPageSizeChange?.(Number(value)); }}
          >
            <SelectTrigger size='sm' className='w-[78px] bg-background'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent side='top'>
              {finalPageSizeOptions.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='flex items-center gap-2'>
          <Button
            type='button'
            variant='outline'
            size='icon-sm'
            disabled={locked || !onPageChange || safePage <= 1}
            onClick={() => changePage(safePage - 1)}
          >
            <ChevronLeft className='size-4' />
            <span className='sr-only'>{t("Previous page")}</span>
          </Button>

          {pages.map((item, index) =>
            item === 'ellipsis' ? (
              <span
                key={`ellipsis-${index}`}
                className='flex size-8 items-center justify-center text-muted-foreground'
              >
                ...
              </span>
            ) : (
              <Button
                key={item}
                type='button'
                variant={item === safePage ? 'default' : 'outline'}
                size='icon-sm'
                disabled={locked || !onPageChange}
                onClick={() => changePage(item)}
              >
                {item}
              </Button>
            ),
          )}

          <Button
            type='button'
            variant='outline'
            size='icon-sm'
            disabled={locked || !onPageChange || safePage >= safeTotalPages}
            onClick={() => changePage(safePage + 1)}
          >
            <ChevronRight className='size-4' />
            <span className='sr-only'>{t("Next page")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
