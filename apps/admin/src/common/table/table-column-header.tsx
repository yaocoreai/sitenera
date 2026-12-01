import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

import { t } from '@admin/common/i18n';
import { Button } from '@admin/common/ui/button';
import { cn } from '@admin/common/utils/style';
import type { AppTableColumnHeaderProps } from '@admin/common/table/types';

export function AppTableColumnHeader({
  column,
  title,
  className,
  allowSortReset = false,
  firstDirection,
  sortCycle,
}: AppTableColumnHeaderProps) {
  const heading = typeof title === 'string' ? t(title) : title;
  if (!column.getCanSort()) {
    return <div className={cn('text-sm font-medium text-foreground', className)}>{heading}</div>;
  }

  return (
    <Button
      type='button'
      variant='ghost'
      onClick={() => {
        if (sortCycle === "desc-asc-none") {
          const sorted = column.getIsSorted();
          if (sorted === "desc") {
            column.toggleSorting(false);
            return;
          }
          if (sorted === "asc") {
            column.clearSorting();
            return;
          }
          column.toggleSorting(true);
          return;
        }
        if (firstDirection === "desc") {
          column.toggleSorting(column.getIsSorted() !== "desc");
          return;
        }
        if (allowSortReset && column.getIsSorted() === 'desc') {
          column.clearSorting();
          return;
        }
        column.toggleSorting(column.getIsSorted() === 'asc');
      }}
      className={cn('-ml-3 h-8 px-3 text-sm font-medium text-foreground', className)}
    >
      <span>{heading}</span>
      {column.getIsSorted() === 'desc' ? (
        <ArrowDown className='size-4' />
      ) : column.getIsSorted() === 'asc' ? (
        <ArrowUp className='size-4' />
      ) : (
        <ArrowUpDown className='size-4 text-muted-foreground' />
      )}
    </Button>
  );
}
