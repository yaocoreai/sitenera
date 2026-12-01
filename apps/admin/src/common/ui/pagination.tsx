import { ChevronLeft, ChevronRight } from 'lucide-react';

import { Button } from '@admin/common/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@admin/common/ui/select';
import { cn } from '@admin/common/utils/style';
import { t } from '@admin/common/i18n';

export interface AppPaginationProps {
  page: number;
  total: number;
  pageSize: number;
  pageSizeOptions?: number[];
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  className?: string;
  showSummary?: boolean;
  selectedCount?: number;
}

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

export function AppPagination({
  page,
  total,
  pageSize,
  pageSizeOptions = [10, 20, 30, 50],
  onPageChange,
  onPageSizeChange,
  className,
  showSummary = true,
  selectedCount = 0,
}: AppPaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pages = resolvePages(safePage, totalPages);

  const currentSize = pageSize ?? pageSizeOptions[0] ?? 10;
  const finalPageSizeOptions = pageSizeOptions.includes(currentSize)
    ? pageSizeOptions
    : [...pageSizeOptions, currentSize].sort((a, b) => a - b);

  return (
    <div
      className={cn(
        'flex flex-col gap-3 pb-1 text-sm text-muted-foreground xl:flex-row xl:items-center xl:justify-between',
        className,
      )}
    >
      {showSummary && (
        <div className='flex flex-wrap items-center gap-3'>
          <span>
            {selectedCount > 0
              ? t("Selected {selectedCount} of {total}", { selectedCount: selectedCount, total: total })
              : t("{total} records", { total })}
          </span>
          <span>
            {t("Page {page} of {totalPages}", { page: safePage, totalPages })}
          </span>
        </div>
      )}

      <div className='flex flex-wrap items-center gap-3'>
        {onPageSizeChange && (
          <div className='flex items-center gap-2'>
            <span className='text-sm font-medium text-foreground'>{t("Rows per page")}</span>
            <Select
              value={String(currentSize)}
              onValueChange={(value) => onPageSizeChange?.(Number(value))}
            >
              <SelectTrigger className='h-8 w-[78px] bg-background'>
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
        )}

        <div className='flex items-center gap-2'>
          <Button
            type='button'
            variant='outline'
            size='icon-sm'
            disabled={safePage <= 1}
            onClick={() => onPageChange?.(safePage - 1)}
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
                onClick={() => onPageChange?.(item)}
              >
                {item}
              </Button>
            ),
          )}

          <Button
            type='button'
            variant='outline'
            size='icon-sm'
            disabled={safePage >= totalPages}
            onClick={() => onPageChange?.(safePage + 1)}
          >
            <ChevronRight className='size-4' />
            <span className='sr-only'>{t("Next page")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
