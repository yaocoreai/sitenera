import type { ColumnOrderState, RowData } from '@tanstack/react-table';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  type DragEndEvent,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Settings2 } from 'lucide-react';

import { Checkbox } from '@admin/common/ui/checkbox';
import { Button } from '@admin/common/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@admin/common/ui/popover';
import { cn } from '@admin/common/utils/style';
import type { AppTableColumnDef } from '@admin/common/table';
import type { AppDataViewOptionsProps } from '@admin/common/data/types';
import { t } from "@admin/common/i18n";

type ViewOption = {
  id: string;
  label: string;
  pinnedSide?: 'left' | 'right';
};

function canScrollColumnList(element: Element) {
  return element !== document.scrollingElement
    && element !== document.documentElement
    && element !== document.body;
}

function reorderViewOptions(
  viewOptions: ViewOption[],
  columnOrder: ColumnOrderState | undefined,
) {
  const rankedIds = new Map((columnOrder ?? []).map((id, index) => [id, index]));

  return [...viewOptions].sort((left, right) => {
    const leftRank = rankedIds.get(left.id);
    const rightRank = rankedIds.get(right.id);

    if (leftRank === undefined && rightRank === undefined) {
      return 0;
    }

    if (leftRank === undefined) {
      return 1;
    }

    if (rightRank === undefined) {
      return -1;
    }

    return leftRank - rightRank;
  });
}

function SortableViewOption({
  option,
  checked,
  onCheckedChange,
  disabled = false,
}: {
  option: ViewOption;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: option.id,
    disabled,
  });

  return (
    <label
      ref={setNodeRef}
      className={cn(
        'flex items-center gap-2 rounded-md px-1 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted/70',
        isDragging && 'bg-muted',
      )}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
    >
      <button
        type='button'
        {...attributes}
        {...listeners}
        className={cn(
          'inline-flex h-7 shrink-0 items-center justify-center rounded-md text-muted-foreground',
          disabled ? 'cursor-not-allowed' : 'cursor-move',
        )}
        aria-label={
          disabled
            ? t("{label} is pinned and cannot be reordered here", { label: t(option.label) })
            : t("Reorder {label}", { label: t(option.label) })
        }
        aria-disabled={disabled}
      >
        {disabled ? (
          <GripVertical className='pointer-events-none size-4' />
        ) : (
          <GripVertical className='pointer-events-none size-4' />
        )}
      </button>
      <span>{t(option.label)}</span>
      <Checkbox
        className='ml-auto shrink-0'
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(Boolean(value))}
      />
    </label>
  );
}

function getColumnId<TData extends RowData>(column: AppTableColumnDef<TData>) {
  if ('id' in column && typeof column.id === 'string') {
    return column.id;
  }

  if ('accessorKey' in column && typeof column.accessorKey === 'string') {
    return column.accessorKey;
  }

  return undefined;
}

function getLeafViewOptions<TData extends RowData>(
  columns: AppTableColumnDef<TData>[],
): ViewOption[] {
  return columns.flatMap((column) => {
    if ('columns' in column && Array.isArray(column.columns) && column.columns.length > 0) {
      return getLeafViewOptions(column.columns as AppTableColumnDef<TData>[]);
    }

    if (column.enableHiding === false) {
      return [];
    }

    const id = getColumnId(column);

    if (!id) {
      return [];
    }

    const label =
      column.meta?.label ??
      (typeof column.header === 'string' ? column.header : id);

    return [{ id, label, pinnedSide: column.meta?.pin }];
  });
}

export function AppDataViewOptions<TData extends RowData>({
  columns,
  columnVisibility,
  columnOrder,
  className,
  onColumnVisibilityChange,
  onColumnOrderChange,
}: AppDataViewOptionsProps<TData>) {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const viewOptions = reorderViewOptions(getLeafViewOptions(columns), columnOrder);
  const sortableViewOptions = viewOptions.filter((option) => !option.pinnedSide);
  const pinnedViewOptions = viewOptions.filter((option) => option.pinnedSide);

  if (viewOptions.length === 0) {
    return null;
  }

  function handleDragEnd(event: DragEndEvent) {
    if (!onColumnOrderChange) {
      return;
    }

    const { active, over } = event;

    if (!active || !over || active.id === over.id) {
      return;
    }

    const sortableIds = sortableViewOptions.map((option) => option.id);
    const oldIndex = sortableIds.indexOf(String(active.id));
    const newIndex = sortableIds.indexOf(String(over.id));

    if (oldIndex < 0 || newIndex < 0) {
      return;
    }

    const nextSortableIds = arrayMove(sortableIds, oldIndex, newIndex);
    let sortableIndex = 0;
    const nextColumnOrder = viewOptions.map((option) =>
      option.pinnedSide ? option.id : nextSortableIds[sortableIndex++] ?? option.id,
    );

    onColumnOrderChange(nextColumnOrder);
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type='button' variant='outline' size='sm' className={className}>
          <Settings2 className='size-4' />
          {t("Columns")}</Button>
      </PopoverTrigger>
      <PopoverContent
        align='end'
        collisionPadding={8}
        className='flex w-64 max-h-(--radix-popover-content-available-height) flex-col overflow-hidden p-3'
      >
        <div className='shrink-0'>
          <div className='text-sm font-medium text-foreground'>{t("Visibility and order")}</div>
          <div className='mt-1 text-xs text-muted-foreground'>
            {t("Toggle column visibility and drag handles to reorder. Pinned columns can only be shown or hidden.")}</div>
        </div>
        <div className='mt-3 flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain'>
          {pinnedViewOptions.length > 0 ? (
            <div className='grid gap-1'>
              {pinnedViewOptions.map((option) => {
                const isVisible = columnVisibility[option.id] !== false;

                return (
                  <SortableViewOption
                    key={option.id}
                    option={option}
                    checked={isVisible}
                    disabled
                    onCheckedChange={(checked) =>
                      onColumnVisibilityChange({
                        ...columnVisibility,
                        [option.id]: checked,
                      })
                    }
                  />
                );
              })}
            </div>
          ) : null}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
            autoScroll={{ canScroll: canScrollColumnList }}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={sortableViewOptions.map((option) => option.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className='grid gap-1'>
                {sortableViewOptions.map((option) => {
                  const isVisible = columnVisibility[option.id] !== false;

                  return (
                    <SortableViewOption
                      key={option.id}
                      option={option}
                      checked={isVisible}
                      onCheckedChange={(checked) =>
                        onColumnVisibilityChange({
                          ...columnVisibility,
                          [option.id]: checked,
                        })
                      }
                    />
                  );
                })}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      </PopoverContent>
    </Popover>
  );
}
