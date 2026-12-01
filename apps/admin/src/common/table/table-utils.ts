import type { CSSProperties } from 'react';
import type {
  Column,
  ColumnDef,
  ColumnPinningState,
  RowData,
} from '@tanstack/react-table';
import { arrayMove } from '@dnd-kit/sortable';

function getColumnDefId<TData extends RowData>(columnDef: ColumnDef<TData>): string | undefined {
  if ('id' in columnDef && columnDef.id) {
    return columnDef.id;
  }

  if ('accessorKey' in columnDef && typeof columnDef.accessorKey === 'string') {
    return columnDef.accessorKey;
  }

  return undefined;
}

export function getInitialColumnPinning<TData extends RowData>(
  columns: ColumnDef<TData>[],
): ColumnPinningState {
  const pinning = { left: [] as string[], right: [] as string[] };
  function collect(columnDefs: ColumnDef<TData>[]) {
    for (const columnDef of columnDefs) {
      if ('columns' in columnDef && Array.isArray(columnDef.columns)) {
        collect(columnDef.columns);
      } else if (columnDef.meta?.pin) {
        const id = getColumnDefId(columnDef);
        if (id) pinning[columnDef.meta.pin].push(id);
      }
    }
  }
  collect(columns);
  return pinning;
}

export function resolveTableColumnWidths<TData extends RowData>(
  columns: Column<TData, unknown>[],
  containerWidth: number,
  isUtilityColumn: (columnId: string) => boolean,
): Map<string, number> {
  const sized = columns.map((column) => {
    const { id, columnDef } = column;
    const pin = column.getIsPinned();
    const utility = isUtilityColumn(id);
    const pinnedRight = pin === 'right' || columnDef.meta?.pin === 'right';
    const chrome = utility || Boolean(pin) || pinnedRight;
    return {
      id,
      size: column.getSize(),
      flexible: !chrome && (columnDef.meta?.autoWidth || columnDef.size == null),
      chrome,
      utility,
      pinnedRight,
    };
  });
  const totalSize = sized.reduce((sum, column) => sum + column.size, 0);
  const widths = new Map(sized.map((column) => [column.id, column.size]));
  const extra = containerWidth - totalSize;

  if (extra <= 0) {
    return widths;
  }

  const preferredFlexible = sized.filter((column) => column.flexible);
  const unpinnedData = preferredFlexible.length ? preferredFlexible : sized.filter((column) => !column.chrome);
  const flexible = unpinnedData.length ? unpinnedData : sized.filter((column) => !column.utility && !column.pinnedRight);
  const flexibleSize = flexible.reduce((sum, column) => sum + column.size, 0);

  if (flexible.length === 0 || flexibleSize <= 0) {
    return widths;
  }

  let assigned = 0;

  flexible.forEach((column, index) => {
    if (index === flexible.length - 1) {
      widths.set(column.id, column.size + (extra - assigned));
      return;
    }

    const share = Math.floor((extra * column.size) / flexibleSize);
    assigned += share;
    widths.set(column.id, column.size + share);
  });

  return widths;
}

export function getCommonPinningStyles<TData extends RowData, TValue>(
  column: Column<TData, TValue>,
  options?: {
    pinnedZIndex?: number;
    width?: number;
  },
): CSSProperties {
  const isPinned = column.getIsPinned();
  const width = options?.width;

  return {
    left: isPinned === 'left' ? `${column.getStart('left')}px` : undefined,
    right: isPinned === 'right' ? `${column.getAfter('right')}px` : undefined,
    position: isPinned ? 'sticky' : 'relative',
    width,
    minWidth: width,
    maxWidth: width,
    zIndex: isPinned ? (options?.pinnedZIndex ?? 1) : 0,
  };
}

export function reorderDataByRowId<TData>(
  data: TData[],
  activeId: string,
  overId: string,
  resolveRowId: (row: TData, index: number) => string,
): TData[] {
  const oldIndex = data.findIndex((item, index) => resolveRowId(item, index) === activeId);
  const newIndex = data.findIndex((item, index) => resolveRowId(item, index) === overId);

  if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
    return data;
  }

  return arrayMove(data, oldIndex, newIndex);
}
