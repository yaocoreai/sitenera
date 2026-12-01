import { useComponentAgent } from "../agent/components";
import { RowActionMenusContext, type RowActionMenus } from "../agent/row-action-menu";
import { isTableActionColumn, tableAgent } from "./agent";
import { readTableCells, readTableRowActions } from "./agent-cells";
import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  type Cell,
  type Column,
  type ColumnDef,
  type ColumnOrderState,
  type ColumnPinningState,
  type ExpandedState,
  type Header,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type OnChangeFn,
  type Row,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Table as ReactTable,
  type VisibilityState,
} from '@tanstack/react-table';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  type DragEndEvent,
  type DragStartEvent,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronRight, GripVertical, Inbox, TriangleAlert } from 'lucide-react';

import { Checkbox } from '@admin/common/ui/checkbox';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@admin/common/ui/empty';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@admin/common/ui/table';
import { Spinner } from '@admin/common/ui/spinner';
import { ColumnValueOverride } from '@admin/common/data/column-value-context';
import { TypedColumnCell } from '@admin/common/table/column-value-cell';
import type { AppTableProps } from '@admin/common/table/types';
import {
  getCommonPinningStyles,
  getInitialColumnPinning,
  reorderDataByRowId,
  resolveTableColumnWidths,
} from '@admin/common/table/table-utils';
import { cn } from '@admin/common/utils/style';
import { msg, t, useT, useUiText } from '@admin/common/i18n';

const APP_TABLE_DRAG_HANDLE_COLUMN_ID = '__app-table-drag-handle__';
const APP_TABLE_ROW_EXPANDER_COLUMN_ID = '__app-table-row-expander__';
const APP_TABLE_ROW_SELECTION_COLUMN_ID = '__app-table-row-selection__';
const APP_TABLE_PINNING_BREAKPOINT = 1024;
const utilityColumnIds = new Set([
  APP_TABLE_DRAG_HANDLE_COLUMN_ID,
  APP_TABLE_ROW_SELECTION_COLUMN_ID,
  APP_TABLE_ROW_EXPANDER_COLUMN_ID,
]);
const utilityColumnDefaults = {
  header: () => null,
  enableSorting: false,
  enableHiding: false,
  size: 36,
  meta: {
    pin: 'left' as const,
    className: 'w-9 px-1.5',
    headerClassName: 'w-9 px-1.5',
  },
};
const verticalDragModifiers = [restrictToVerticalAxis];

function AppTableDragContext(props: ComponentProps<typeof DndContext>) {
  const sensors = useSensors(
    useSensor(MouseSensor),
    useSensor(TouchSensor),
    useSensor(KeyboardSensor),
  );

  return <DndContext {...props} sensors={sensors} autoScroll={false} />;
}

function getResponsiveColumnPinning<TData extends RowData>(
  columns: ColumnDef<TData>[],
  enablePinnedColumns: boolean,
  pinUtilityColumns: boolean,
): ColumnPinningState {
  if (!enablePinnedColumns) {
    return { left: [], right: [] };
  }

  const pinning = getInitialColumnPinning(columns);
  if (pinUtilityColumns) {
    return pinning;
  }

  return {
    left: (pinning.left ?? []).filter((id) => !utilityColumnIds.has(id)),
    right: (pinning.right ?? []).filter((id) => !utilityColumnIds.has(id)),
  };
}

function normalizeColumns<TData extends RowData>(
  columns: ColumnDef<TData>[],
  customCells: Set<ColumnDef<TData>['cell']>,
): ColumnDef<TData>[] {
  return columns.map((columnDef) => {
    if (columnDef.cell && typeof columnDef.cell !== 'string') customCells.add(columnDef.cell);
    if ('columns' in columnDef && Array.isArray(columnDef.columns)) {
      return {
        ...columnDef,
        columns: normalizeColumns(columnDef.columns as ColumnDef<TData>[], customCells),
      };
    }

    const valueType = columnDef.meta?.valueType;
    const withSorting = columnDef.enableSorting === undefined
      ? { ...columnDef, enableSorting: false as const }
      : columnDef;
    if (!valueType || withSorting.cell) return withSorting;
    const valueContext = columnDef.meta?.valueContext;
    return {
      ...withSorting,
      cell: ({ getValue }) => (
        <TypedColumnCell type={valueType} value={getValue()} context={valueContext} />
      ),
    };
  });
}

function AppTableState({
  columnCount,
  viewportStyle,
  icon,
  title,
  message,
  tone = 'muted',
}: {
  columnCount: number;
  viewportStyle?: CSSProperties;
  icon: ReactNode;
  title: ReactNode;
  message: ReactNode;
  tone?: 'muted' | 'destructive';
}) {
  return (
    <TableRow>
      <TableCell colSpan={columnCount} className='py-10 whitespace-normal'>
        <div className='sticky left-0 flex justify-center' style={viewportStyle}>
          <Empty className='mx-auto max-w-md'>
            <EmptyMedia
              variant={tone === 'destructive' ? 'error' : 'icon'}
              className={tone === 'destructive' ? undefined : 'bg-muted text-muted-foreground'}
            >
              {icon}
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>{typeof title === 'string' ? t(title) : title}</EmptyTitle>
              {typeof message === 'string' ? (
                <EmptyDescription>{t(message)}</EmptyDescription>
              ) : typeof message === 'number' ? (
                <EmptyDescription>{message}</EmptyDescription>
              ) : (
                message
              )}
            </EmptyHeader>
          </Empty>
        </div>
      </TableCell>
    </TableRow>
  );
}

function pinningStateEquals(left: ColumnPinningState, right: ColumnPinningState) {
  return (
    (left.left ?? []).join('\0') === (right.left ?? []).join('\0') &&
    (left.right ?? []).join('\0') === (right.right ?? []).join('\0')
  );
}

function getRowRecordId<TData extends RowData>(row: TData) {
  return typeof row === 'object' && row !== null && 'id' in row
    ? (row as { id?: string | number }).id
    : undefined;
}

function getDefaultRowId<TData extends RowData>(row: TData, index: number) {
  const recordId = getRowRecordId(row);
  return recordId === undefined ? String(index) : String(recordId);
}

function isUtilityColumnId(columnId: string) {
  return utilityColumnIds.has(columnId);
}

function agentActionMode<TData extends RowData>(column: Column<TData, unknown>) {
  const configured = column.columnDef.meta?.agentActions;
  if (configured === false || isUtilityColumnId(column.id)) return "off";
  if (isTableActionColumn(column.id, configured)) return "inline";
}

function getPinnedOverlayStyle<TData extends RowData>(
  column: Column<TData, unknown>,
  width: number | undefined,
) {
  const baseStyle = getCommonPinningStyles(column, {
    pinnedZIndex: 3,
    width,
  });

  if (!column.getIsPinned()) {
    return baseStyle;
  }

  return {
    ...baseStyle,
    backgroundImage:
      'linear-gradient(hsl(var(--muted) / 0.5), hsl(var(--muted) / 0.5)), linear-gradient(hsl(var(--background)), hsl(var(--background)))',
  };
}

function getPinnedBoundaryClassName<TData extends RowData>(
  column: Column<TData, unknown>,
  hasHorizontalOverflow: boolean,
) {
  if (!hasHorizontalOverflow) {
    return null;
  }

  const isPinned = column.getIsPinned();

  if (isPinned === 'left' && column.getIsLastColumn('left')) {
    return 'after:pointer-events-none after:absolute after:bottom-0 after:right-0 after:top-0 after:w-[0.5px] after:bg-border after:content-[""]';
  }

  if (isPinned === 'right' && column.getIsFirstColumn('right')) {
    return 'after:pointer-events-none after:absolute after:bottom-0 after:left-0 after:top-0 after:w-[0.5px] after:bg-border after:content-[""]';
  }

  return null;
}

function fixedColumnWidth<TData extends RowData>(
  column: Column<TData, unknown>,
  columnWidths: ReadonlyMap<string, number>,
) {
  if (column.columnDef.meta?.fitContent) return undefined;
  return columnWidths.get(column.id);
}

function AppTableColGroup<TData extends RowData>({
  columns,
  columnWidths,
}: {
  columns: Column<TData, unknown>[];
  columnWidths: ReadonlyMap<string, number>;
}) {
  return (
    <colgroup>
      {columns.map((column) => {
        const width = fixedColumnWidth(column, columnWidths);
        return <col key={column.id} style={width === undefined ? undefined : { width }} />;
      })}
    </colgroup>
  );
}

function ExpandToggleButton({
  canExpand,
  isExpanded,
  isLoading,
  onToggleExpand,
}: {
  canExpand: boolean;
  isExpanded: boolean;
  isLoading: boolean;
  onToggleExpand: () => void;
}) {
  if (!canExpand) {
    return <span className='size-6' aria-hidden='true' />;
  }

  return (
    <button
      type='button'
      className='inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-70'
      onClick={(event) => {
        event.stopPropagation();
        onToggleExpand();
      }}
      disabled={isLoading}
      aria-label={isExpanded ? t("Collapse content") : t("Expand content")}
    >
      {isLoading ? (
        <Spinner className='size-4' />
      ) : isExpanded ? (
        <ChevronDown className='size-4' />
      ) : (
        <ChevronRight className='size-4' />
      )}
    </button>
  );
}

function TreeCellContent({
  content,
  depth,
  indentSize,
}: {
  content: ReactNode;
  depth: number;
  indentSize: number;
}) {
  return (
    <div className='flex min-w-0 items-center'>
      {Array.from({ length: depth }).map((_, index) => {
        const isLast = index === depth - 1;
        const leftPos = index * indentSize + indentSize / 2;

        return (
          <div key={index} className='absolute inset-y-0' style={{ left: leftPos }}>
            {isLast ? (
              <>
                <div className='absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/60' />

                <div
                  className='absolute top-0 w-px'
                  style={{
                    bottom: 'calc(50% + 7px)',
                    backgroundImage:
                      'linear-gradient(to bottom, hsl(var(--border) / 0.8) 50%, transparent 50%)',
                    backgroundSize: '1px 8px',
                    backgroundRepeat: 'repeat-y',
                  }}
                />

                <div
                  className='absolute bottom-0 w-px'
                  style={{
                    top: 'calc(50% + 7px)',
                    backgroundImage:
                      'linear-gradient(to bottom, hsl(var(--border) / 0.8) 50%, transparent 50%)',
                    backgroundSize: '1px 8px',
                    backgroundRepeat: 'repeat-y',
                  }}
                />

                <div
                  className='absolute top-1/2 h-[1.5px] -translate-y-1/2'
                  style={{
                    left: '6px',
                    width: Math.max(4, indentSize / 2 + 8),
                    backgroundImage:
                      'linear-gradient(to right, hsl(var(--border) / 0.8) 50%, transparent 50%)',
                    backgroundSize: '8px 1.5px',
                    backgroundRepeat: 'repeat-x',
                  }}
                />
              </>
            ) : (
              <div
                className='absolute bottom-0 top-0 w-px'
                style={{
                  backgroundImage:
                    'linear-gradient(to bottom, hsl(var(--border) / 0.8) 50%, transparent 50%)',
                  backgroundSize: '1px 8px',
                  backgroundRepeat: 'repeat-y',
                }}
              />
            )}
          </div>
        );
      })}

      <div className='min-w-0 flex-1' style={{ paddingLeft: depth * indentSize + 6 }}>
        {content}
      </div>
    </div>
  );
}

function ignoreRowDoubleClick(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(
    'button, a, input, textarea, select, [role="button"], [data-row-ignore-activate]',
  ));
}

type CellPresentation = {
  style: CSSProperties;
  className: string;
  selectedClassName: string;
  agentActions: ReturnType<typeof agentActionMode>;
  customCell: boolean;
};

type AppTableRowProps<TData extends RowData> = {
  row: Row<TData>;
  cellPresentation: ReadonlyMap<string, CellPresentation>;
  isReorderDisabled: boolean;
  treeIndentColumnId: string | undefined;
  treeIndentSize: number;
  isSelected: boolean;
  canSelect: boolean;
  selectionDisabled: boolean;
  canExpand: boolean;
  isExpanded: boolean;
  isExpanding: boolean;
  translate: typeof t;
  onToggleTreeRowExpand: (row: Row<TData>) => void;
  selectRowOnClick?: boolean;
  expandOnRowClick?: boolean;
  onRowDoubleClick?: (row: Row<TData>) => void;
  className?: string;
  dimmed?: boolean;
  sortable?: boolean;
};

const RowDragHandleContext = createContext<Pick<ReturnType<typeof useSortable>, 'attributes' | 'listeners'> | null>(null);
const CustomCellRenderContext = createContext<object | null>(null);

function CustomTableCell<TData extends RowData>({ cell }: { cell: Cell<TData, unknown> }) {
  useContext(CustomCellRenderContext);
  return flexRender(cell.column.columnDef.cell, cell.getContext());
}

function RowDragHandle({ disabled, sortable }: { disabled: boolean; sortable?: boolean }) {
  const rowDragHandle = useContext(RowDragHandleContext);
  const dragHandle = sortable ? rowDragHandle : null;
  return (
    <div
      data-row-ignore-activate=""
      {...dragHandle?.attributes}
      {...dragHandle?.listeners}
      className={cn(
        'inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors',
        disabled
          ? 'cursor-not-allowed text-muted-foreground/50'
          : 'cursor-grab text-muted-foreground hover:bg-muted',
        dragHandle && !disabled && 'active:cursor-grabbing',
      )}
      aria-label={t("Drag to reorder")}
    >
      <GripVertical className='size-4' />
    </div>
  );
}

function SortableTableRow({
  rowId,
  disabled,
  children,
  ...props
}: ComponentProps<typeof TableRow> & { rowId: string; disabled: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rowId,
    disabled,
  });
  const dragHandle = useMemo(() => ({ attributes, listeners }), [attributes, listeners]);

  return (
    <TableRow
      {...props}
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0 : 1,
        zIndex: isDragging ? 2 : 0,
        position: 'relative',
      }}
    >
      <RowDragHandleContext.Provider value={dragHandle}>{children}</RowDragHandleContext.Provider>
    </TableRow>
  );
}

function AppTableRow<TData extends RowData>({
  row,
  cellPresentation,
  isReorderDisabled,
  treeIndentColumnId,
  treeIndentSize,
  isSelected,
  canSelect,
  selectionDisabled,
  canExpand,
  isExpanded,
  isExpanding,
  translate: t,
  onToggleTreeRowExpand,
  selectRowOnClick,
  expandOnRowClick,
  onRowDoubleClick,
  className,
  dimmed,
  sortable,
}: AppTableRowProps<TData>) {
  const expandByClick = expandOnRowClick && canExpand;
  const selectByClick = selectRowOnClick && canSelect;
  const rowProps = {
    'data-agent-row-key': row.id,
    'data-state': isSelected && 'selected',
    className: cn(dimmed && 'opacity-15', (expandByClick || selectByClick) && 'cursor-pointer', className),
    onClick: expandByClick
      ? () => onToggleTreeRowExpand(row)
      : selectByClick
        ? () => row.toggleSelected(!row.getIsSelected())
        : undefined,
    onDoubleClick: onRowDoubleClick ? (event: MouseEvent<HTMLTableRowElement>) => {
      if (ignoreRowDoubleClick(event.target)) return;
      onRowDoubleClick(row);
    } : undefined,
  };

  const cells = row.getVisibleCells().map((cell) => {
    const { id, columnDef } = cell.column;
    const presentation = cellPresentation.get(id);
    let content: ReactNode;
    if (id === APP_TABLE_DRAG_HANDLE_COLUMN_ID) {
      content = <RowDragHandle disabled={isReorderDisabled} sortable={sortable} />;
    } else if (id === APP_TABLE_ROW_SELECTION_COLUMN_ID) {
      content = (
        <div
          className='flex items-center justify-center'
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Checkbox
            checked={isSelected}
            onCheckedChange={(value) => row.toggleSelected(Boolean(value))}
            disabled={selectionDisabled || !canSelect}
            aria-label={t("Select current row")}
          />
        </div>
      );
    } else if (id === APP_TABLE_ROW_EXPANDER_COLUMN_ID) {
      content = (
        <div className='flex items-center justify-center'>
          <ExpandToggleButton
            canExpand={canExpand}
            isExpanded={isExpanded}
            isLoading={isExpanding}
            onToggleExpand={() => onToggleTreeRowExpand(row)}
          />
        </div>
      );
    } else {
      content = presentation?.customCell ? <CustomTableCell cell={cell} /> : flexRender(columnDef.cell, cell.getContext());
      if (row.depth > 0 && id === treeIndentColumnId) {
        content = <TreeCellContent content={content} depth={row.depth} indentSize={treeIndentSize} />;
      }
    }

    return (
      <TableCell
        key={cell.id}
        data-agent-column-key={id}
        data-agent-actions={presentation?.agentActions}
        style={presentation?.style}
        className={isSelected ? presentation?.selectedClassName : presentation?.className}
      >
        {content}
      </TableCell>
    );
  });

  return sortable ? (
    <SortableTableRow {...rowProps} rowId={row.id} disabled={isReorderDisabled}>
      {cells}
    </SortableTableRow>
  ) : <TableRow {...rowProps}>{cells}</TableRow>;
}

const MemoizedAppTableRow = memo(AppTableRow) as typeof AppTableRow;

export function AppTable<TData extends RowData>({
  data,
  columns,
  getRowId,
  rowKeysArePositional = false,
  emptyMessage = 'No data',
  errorMessage = msg('Failed to load data. Try again later.'),
  renderHeader,
  className,
  headerClassName,
  tableClassName,
  enableColumnPinning = true,
  pinColumnsOnNarrow = false,
  pinUtilityColumns = true,
  isLoading = false,
  isError = false,
  loadingRowCount = 5,
  enableRowSelection = false,
  enableMultiRowSelection = true,
  rowSelectionDisabled: selectionDisabled = false,
  selectRowOnClick = false,
  onRowDoubleClick,
  enableRowReorder = false,
  disableRowReorder = false,
  keepReorderWhileSorted = false,
  rowSelection,
  onRowSelectionChange,
  rowClassName,
  sorting: controlledSorting,
  sortingDisabled = false,
  onSortingChange,
  manualSorting = false,
  columnVisibility,
  onColumnVisibilityChange,
  columnOrder,
  onColumnOrderChange,
  onRowReorderStart,
  onRowReorderOver,
  onRowReorderFinish,
  onDataReorder,
  tree,
  expandable,
  columnValues,
}: AppTableProps<TData>) {
  const uiText = useUiText();
  const translate = useT();
  const agentTable = useRef<HTMLTableElement>(null);
  const tableData = useMemo(() => [...data], [data]);
  const [sorting, setSorting] = useState<SortingState>([]);
  const resolvedSorting = controlledSorting ?? sorting;
  const canSort = !sortingDisabled && (controlledSorting === undefined || Boolean(onSortingChange));
  const handleSortingChange: OnChangeFn<SortingState> = (updater) => {
    if (!canSort) return;
    onSortingChange?.(updater);
    if (controlledSorting === undefined) setSorting(updater);
  };
  const [internalRowSelection, setInternalRowSelection] = useState<RowSelectionState>({});
  const [internalColumnVisibility, setInternalColumnVisibility] = useState<VisibilityState>({});
  const [internalColumnOrder, setInternalColumnOrder] = useState<ColumnOrderState>([]);
  const [internalExpanded, setInternalExpanded] = useState<ExpandedState>(
    () => expandable?.defaultExpanded ?? tree?.defaultExpanded ?? {},
  );
  const [loadingTreeRowIds, setLoadingTreeRowIds] = useState<string[]>([]);
  const [loadedTreeRowIds, setLoadedTreeRowIds] = useState<string[]>([]);
  const [activeDragRowId, setActiveDragRowId] = useState<string | null>(null);
  const [hasMounted, setHasMounted] = useState(false);
  const [layout, setLayout] = useState<{ width: number; hasHorizontalOverflow: boolean }>();
  const containerWidth = layout?.width ?? 0;
  const hasHorizontalOverflow = layout?.hasHorizontalOverflow ?? false;
  const pinningWidth = layout?.width ?? (typeof window === 'undefined' ? 0 : window.innerWidth);
  const enablePinnedColumns = enableColumnPinning && (
    pinColumnsOnNarrow || pinningWidth >= APP_TABLE_PINNING_BREAKPOINT
  );
  const resolvedRowSelection = rowSelection ?? internalRowSelection;
  const resolvedColumnVisibility = columnVisibility ?? internalColumnVisibility;
  const resolvedColumnOrder = columnOrder ?? internalColumnOrder;
  const resolvedExpanded = expandable?.expanded ?? tree?.expanded ?? internalExpanded;
  const isTreeMode = Boolean(tree);
  const hasExpandableRows = isTreeMode || Boolean(expandable);
  const canReorderRows = enableRowReorder === true;
  const enableDragContext = canReorderRows || activeDragRowId !== null;
  const hasRowSelection = enableRowSelection !== false;
  const isSelectionLocked = typeof selectionDisabled === "function" ? selectionDisabled : () => selectionDisabled;
  const rowSelectionDisabled = isSelectionLocked();
  const resolveRowId = getRowId ?? getDefaultRowId<TData>;
  const normalizedLoadingRowCount = Math.max(1, loadingRowCount);
  const treeIndentSize = Math.max(12, tree?.indentSize ?? 32);
  const loadingTreeRowIdSet = useMemo(() => new Set(loadingTreeRowIds), [loadingTreeRowIds]);
  const loadedTreeRowIdSet = useMemo(() => new Set(loadedTreeRowIds), [loadedTreeRowIds]);

  const { dataColumns, customCells } = useMemo(() => {
    const customCells = new Set<ColumnDef<TData>['cell']>();
    return { dataColumns: normalizeColumns(columns, customCells), customCells };
  }, [columns]);
  const resolvedColumns = useMemo(() => {
    const utilityColumns: ColumnDef<TData>[] = [];

    if (canReorderRows) {
      utilityColumns.push({
        id: APP_TABLE_DRAG_HANDLE_COLUMN_ID,
        ...utilityColumnDefaults,
      });
    }

    if (hasRowSelection) {
      utilityColumns.push({
        ...utilityColumnDefaults,
        id: APP_TABLE_ROW_SELECTION_COLUMN_ID,
        header: ({ table }: { table: ReactTable<TData> }) => {
          if (!enableMultiRowSelection) {
            return <span className="sr-only">{t("Select row")}</span>;
          }
          const hasSelectableRows = table.getRowModel().rows.some((row) => row.getCanSelect());

          return (
            <div className='flex items-center justify-center'>
              <Checkbox
                checked={
                  table.getIsAllPageRowsSelected() ||
                  (table.getIsSomePageRowsSelected() && 'indeterminate')
                }
                onCheckedChange={(value) => table.toggleAllPageRowsSelected(Boolean(value))}
                disabled={rowSelectionDisabled || !hasSelectableRows}
                aria-label={t("Select all rows on this page")}
              />
            </div>
          );
        },
      });
    }

    if (hasExpandableRows) {
      utilityColumns.push({
        id: APP_TABLE_ROW_EXPANDER_COLUMN_ID,
        ...utilityColumnDefaults,
      });
    }

    return [...utilityColumns, ...dataColumns];
  }, [canReorderRows, dataColumns, enableMultiRowSelection, hasExpandableRows, hasRowSelection, rowSelectionDisabled]);

  const [columnPinning, setColumnPinning] = useState(() =>
    getResponsiveColumnPinning(resolvedColumns, enablePinnedColumns, pinUtilityColumns),
  );

  useEffect(() => {
    const tableElement = agentTable.current;
    const scrollContainer = tableElement?.parentElement;
    if (!tableElement || !scrollContainer) return;

    const measure = () => {
      const width = scrollContainer.clientWidth;
      const hasHorizontalOverflow = scrollContainer.scrollWidth - width > 1;
      setLayout((current) => current?.width === width && current.hasHorizontalOverflow === hasHorizontalOverflow
        ? current
        : { width, hasHorizontalOverflow });
    };

    measure();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(scrollContainer);
    observer.observe(tableElement);
    return () => observer.disconnect();
  }, [enableDragContext]);

  useEffect(() => {
    const nextPinning = getResponsiveColumnPinning(resolvedColumns, enablePinnedColumns, pinUtilityColumns);
    setColumnPinning((current) =>
      pinningStateEquals(current, nextPinning) ? current : nextPinning,
    );
  }, [enablePinnedColumns, pinUtilityColumns, resolvedColumns]);

  const handleRowSelectionChange: OnChangeFn<RowSelectionState> = (updater) => {
    if (isSelectionLocked()) return;
    if (!onRowSelectionChange) {
      setInternalRowSelection(updater);
      return;
    }

    onRowSelectionChange(updater);

    if (rowSelection === undefined) {
      setInternalRowSelection(updater);
    }
  };

  const handleColumnVisibilityChange: OnChangeFn<VisibilityState> = (updater) => {
    if (!onColumnVisibilityChange) {
      setInternalColumnVisibility(updater);
      return;
    }

    onColumnVisibilityChange(updater);

    if (columnVisibility === undefined) {
      setInternalColumnVisibility(updater);
    }
  };

  const handleColumnOrderChange: OnChangeFn<ColumnOrderState> = (updater) => {
    if (!onColumnOrderChange) {
      setInternalColumnOrder(updater);
      return;
    }

    onColumnOrderChange(updater);

    if (columnOrder === undefined) {
      setInternalColumnOrder(updater);
    }
  };

  const handleExpandedChange: OnChangeFn<ExpandedState> = (updater) => {
    const controlledHandler = expandable?.onExpandedChange ?? tree?.onExpandedChange;

    if (!controlledHandler) {
      setInternalExpanded(updater);
      return;
    }

    controlledHandler(updater);

    if (expandable?.expanded === undefined && tree?.expanded === undefined) {
      setInternalExpanded(updater);
    }
  };

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: tableData,
    columns: resolvedColumns,
    defaultColumn: {
      size: undefined,
    },
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: hasExpandableRows ? getExpandedRowModel() : undefined,
    getSortedRowModel: manualSorting ? undefined : getSortedRowModel(),
    manualSorting,
    enableSorting: canSort,
    getRowId: resolveRowId,
    getSubRows: isTreeMode ? (originalRow) => tree?.getSubRows?.(originalRow) : undefined,
    getRowCanExpand: hasExpandableRows
      ? (row) => {
          const treeCanExpand = isTreeMode
            ? (tree?.getRowCanExpand?.(row.original, row) ??
              Boolean(tree?.getSubRows?.(row.original)?.length))
            : false;
          const detailCanExpand = expandable
            ? (expandable.getRowCanExpand?.(row.original, row) ?? true)
            : false;

          return treeCanExpand || detailCanExpand;
        }
      : undefined,
    onExpandedChange: hasExpandableRows ? handleExpandedChange : undefined,
    autoResetExpanded: false,
    enableRowSelection: hasRowSelection
      ? typeof enableRowSelection === 'function'
        ? (row) => enableRowSelection(row.original, row)
        : enableRowSelection
      : false,
    enableMultiRowSelection: hasRowSelection ? enableMultiRowSelection : false,
    ...(tree?.enableSubRowSelection === undefined ? {} : { enableSubRowSelection: tree.enableSubRowSelection }),
    onSortingChange: handleSortingChange,
    onRowSelectionChange: handleRowSelectionChange,
    onColumnVisibilityChange: handleColumnVisibilityChange,
    onColumnOrderChange: handleColumnOrderChange,
    onColumnPinningChange: setColumnPinning,
    state: {
      sorting: resolvedSorting,
      rowSelection: resolvedRowSelection,
      columnVisibility: resolvedColumnVisibility,
      columnOrder: resolvedColumnOrder,
      columnPinning,
      expanded: hasExpandableRows ? resolvedExpanded : undefined,
    },
  });

  const [rowActionMenus] = useState<RowActionMenus>(() => new Map());
  useComponentAgent("table", () => tableAgent(table, {
    loading: isLoading,
    error: isError,
    canSelect: hasRowSelection && (rowSelection === undefined || Boolean(onRowSelectionChange)),
    isSelectionLocked,
    canSort,
    hasStableRowKey: (row) => !rowKeysArePositional && (getRowId !== undefined || getRowRecordId(row) != null),
    setRowExpanded: hasExpandableRows && (
      (expandable?.expanded === undefined && tree?.expanded === undefined) ||
      expandable?.onExpandedChange || tree?.onExpandedChange
    ) ? handleRowExpand : undefined,
    isRowExpanding: isTreeRowLoading,
    isUtilityColumn: isUtilityColumnId,
    readCells: (rows, columns) => readTableCells(agentTable.current, rows, columns),
    readRowActions: (rows) => readTableRowActions(agentTable.current, rows, rowActionMenus),
  }));

  const isReorderDisabled = disableRowReorder || (!keepReorderWhileSorted && resolvedSorting.length > 0);
  const enableClientDnd = canReorderRows && hasMounted;
  const visibleColumns = table.getVisibleLeafColumns();
  const columnCount = visibleColumns.length || 1;
  const { rows: visibleRows, rowsById } = table.getRowModel();
  const activeDragRow = activeDragRowId === null ? undefined : rowsById[activeDragRowId];
  const treeIndentColumnId = isTreeMode
    ? visibleColumns.find((column) => !isUtilityColumnId(column.id))?.id
    : undefined;
  const footerGroups = table.getFooterGroups();
  const hasFooter = footerGroups.some((footerGroup) =>
    footerGroup.headers.some(
      (header) =>
        !header.isPlaceholder &&
        header.column.columnDef.footer !== undefined &&
        header.column.columnDef.footer !== null,
    ),
  );

  function handleDragStart(event: DragStartEvent) {
    const id = String(event.active.id);
    setActiveDragRowId(id);
    onRowReorderStart?.(id);
  }

  function handleDragCancel() {
    setActiveDragRowId(null);
    onRowReorderFinish?.();
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDragRowId(null);

    if (!canReorderRows || isReorderDisabled) {
      return;
    }

    const { active, over } = event;

    if (!active || !over || active.id === over.id) {
      return;
    }

    const rowModel = table.getRowModel();
    const activeRow = rowModel.rowsById[String(active.id)];
    const overRow = rowModel.rowsById[String(over.id)];

    if (!activeRow || !overRow) {
      return;
    }

    if (
      isTreeMode
      && !tree?.allowRowReparent
      && (activeRow.depth !== overRow.depth || activeRow.parentId !== overRow.parentId)
    ) {
      return;
    }

    const nextData = isTreeMode
      ? tableData
      : reorderDataByRowId(
          tableData,
          String(active.id),
          String(over.id),
          (item, index) => resolveRowId(item, index),
        );

    if (isTreeMode || nextData !== tableData) {
      onDataReorder?.(nextData, {
        activeId: String(active.id),
        overId: String(over.id),
        activeRow: activeRow.original,
        overRow: overRow.original,
        isTreeMode,
        horizontalOffset: event.delta.x,
      });
    }
  }

  const isTreeRowLoading = useCallback((row: Row<TData>) => {
    return Boolean(tree?.isRowLoading?.(row.original, row)) || loadingTreeRowIdSet.has(row.id);
  }, [tree, loadingTreeRowIdSet]);

  const handleRowExpand = useCallback(async (row: Row<TData>, expanded = !row.getIsExpanded(), signal?: AbortSignal) => {
    if (!hasExpandableRows || !row.getCanExpand() || signal?.aborted || isTreeRowLoading(row)) {
      return false;
    }

    if (row.getIsExpanded() === expanded) return true;

    const shouldLoadChildren =
      expanded && isTreeMode && tree?.onLoadChildren &&
      (tree.shouldLoadChildren?.(row.original, row) ??
        (!loadedTreeRowIdSet.has(row.id) && !tree.getSubRows?.(row.original)?.length));

    if (shouldLoadChildren) {
      setLoadingTreeRowIds((current) =>
        current.includes(row.id) ? current : [...current, row.id],
      );

      try {
        await tree.onLoadChildren?.(row.original, row);
        setLoadedTreeRowIds((current) =>
          current.includes(row.id) ? current : [...current, row.id],
        );
      } catch {
        return false;
      } finally {
        setLoadingTreeRowIds((current) => current.filter((item) => item !== row.id));
      }
    }

    if (signal?.aborted) return false;
    row.toggleExpanded(expanded);
    return true;
  }, [hasExpandableRows, isTreeMode, isTreeRowLoading, loadedTreeRowIdSet, tree]);

  function renderExpandedDetailRow(row: Row<TData>) {
    if (!expandable || !row.getIsExpanded()) {
      return null;
    }

    const content = expandable.renderExpandedContent(row.original, row);

    if (content === null || content === undefined) {
      return null;
    }

    return (
      <TableRow key={`${row.id}__expanded`} data-state={row.getIsSelected() && 'selected'}>
        <TableCell
          colSpan={columnCount}
          className={cn(
            'max-w-0 overflow-hidden p-0 whitespace-normal transition-colors',
            row.getIsSelected() ? 'bg-muted' : 'bg-muted/20',
          )}
        >
          <div className='w-full min-w-0 max-w-full overflow-x-auto px-4 py-5'>
            {content}
          </div>
        </TableCell>
      </TableRow>
    );
  }

  function renderBranchFooters(row: Row<TData>, next: Row<TData> | undefined) {
    if (!tree?.renderBranchFooter) return null;
    const footers: ReactNode[] = [];
    for (let branch: Row<TData> | undefined = row; branch && (!next || branch.depth >= next.depth); branch = branch.getParentRow()) {
      if (!branch.getIsExpanded()) continue;
      const content = tree.renderBranchFooter(branch.original);
      if (content == null) continue;
      footers.push(
        <TableRow key={`${branch.id}__branch_footer`}>
          <TableCell colSpan={columnCount} style={{ paddingInlineStart: (branch.depth + 1) * treeIndentSize }}>
            {content}
          </TableCell>
        </TableRow>,
      );
    }
    return footers;
  }

  useEffect(() => {
    if (canReorderRows) setHasMounted(true);
  }, [canReorderRows]);

  const columnSizing = table.getState().columnSizing;
  const columnWidths = useMemo(
    () => resolveTableColumnWidths(visibleColumns, containerWidth, isUtilityColumnId),
    [visibleColumns, containerWidth, columnPinning, columnSizing],
  );
  const cellPresentation = useMemo(() => {
    const presentation = new Map<string, CellPresentation>();
    for (const column of visibleColumns) {
      const classes = [
        'bg-background transition-colors',
        getPinnedBoundaryClassName(column, hasHorizontalOverflow),
        column.columnDef.meta?.className,
        column.id === treeIndentColumnId && 'relative',
      ];
      presentation.set(column.id, {
        style: getCommonPinningStyles(column, { width: fixedColumnWidth(column, columnWidths) }),
        className: cn(classes),
        selectedClassName: cn(classes, 'bg-muted'),
        agentActions: agentActionMode(column),
        customCell: customCells.has(column.columnDef.cell),
      });
    }
    return presentation;
  }, [visibleColumns, columnWidths, customCells, hasHorizontalOverflow, treeIndentColumnId]);
  const columnsFitContent = visibleColumns.some((column) => column.columnDef.meta?.fitContent);
  const tableWidth = Array.from(columnWidths.values()).reduce((sum, width) => sum + width, 0);
  const tableLayoutStyle = columnsFitContent
    ? { width: "max-content", minWidth: "100%" }
    : {
        minWidth: table.getTotalSize(),
        width: tableWidth > 0 ? tableWidth : table.getTotalSize(),
      };
  const tableLayoutClassName = cn(
    columnsFitContent ? "table-auto" : "table-fixed",
    tableClassName,
  );
  const tableStateViewportStyle =
    containerWidth > 0
      ? {
          width: `${containerWidth}px`,
        }
      : undefined;

  const bodyRowProps = {
    cellPresentation,
    isReorderDisabled: !canReorderRows || isReorderDisabled,
    treeIndentColumnId,
    treeIndentSize,
    selectionDisabled: rowSelectionDisabled,
    translate,
    onToggleTreeRowExpand: handleRowExpand,
  };
  const rowIds = useMemo(
    () => enableClientDnd ? visibleRows.map((row) => row.id) : [],
    [enableClientDnd, visibleRows],
  );

  function rowState(row: Row<TData>) {
    return {
      isSelected: row.getIsSelected(),
      canSelect: hasRowSelection && row.getCanSelect(),
      canExpand: hasExpandableRows && row.getCanExpand(),
      isExpanded: hasExpandableRows && row.getIsExpanded(),
      isExpanding: isTreeMode && isTreeRowLoading(row),
    };
  }

  function renderRows() {
    const rows = visibleRows.map((row, index) => (
      <Fragment key={row.id}>
        <MemoizedAppTableRow
          {...bodyRowProps}
          {...rowState(row)}
          row={row}
          sortable={enableClientDnd}
          dimmed={!enableClientDnd && row.id === activeDragRowId}
          selectRowOnClick={selectRowOnClick && !rowSelectionDisabled}
          expandOnRowClick={expandable?.expandOnRowClick === true}
          onRowDoubleClick={onRowDoubleClick}
          className={rowClassName?.(row.original)}
        />
        {renderExpandedDetailRow(row)}
        {renderBranchFooters(row, visibleRows[index + 1])}
      </Fragment>
    ));

    return enableClientDnd ? (
      <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
        {rows}
      </SortableContext>
    ) : rows;
  }

  function renderColumnLabel(header: Header<TData, unknown>, source: 'header' | 'footer') {
    if (header.isPlaceholder) return null;
    const rendered = flexRender(header.column.columnDef[source], header.getContext());
    return typeof rendered === 'string' ? uiText(rendered) : rendered;
  }

  const tableContent = (
    <RowActionMenusContext.Provider value={rowActionMenus}>
      <Table
        ref={agentTable}
        style={tableLayoutStyle}
        className={tableLayoutClassName}
      >
        <AppTableColGroup columns={visibleColumns} columnWidths={columnWidths} />
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead
                  key={header.id}
                  colSpan={header.colSpan}
                  style={getPinnedOverlayStyle(
                    header.column,
                    header.colSpan > 1
                      ? undefined
                      : fixedColumnWidth(header.column, columnWidths),
                  )}
                  className={cn(
                    'border-b bg-muted/50',
                    getPinnedBoundaryClassName(header.column, hasHorizontalOverflow),
                    header.column.columnDef.meta?.headerClassName,
                  )}
                >
                  {renderColumnLabel(header, 'header')}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {isLoading ? (
            Array.from({ length: normalizedLoadingRowCount }).map((_, index) => (
              <TableRow key={`loading-${index}`}>
                <TableCell colSpan={columnCount} className='h-8'>
                  <div className='h-6 animate-pulse rounded-md bg-muted/60' />
                </TableCell>
              </TableRow>
            ))
          ) : isError ? (
            <AppTableState
              columnCount={columnCount}
              viewportStyle={tableStateViewportStyle}
              icon={<TriangleAlert className='size-5' />}
              title={msg("Failed to load")}
              message={errorMessage}
              tone='destructive'
            />
          ) : visibleRows.length > 0 ? (
            renderRows()
          ) : (
            <AppTableState
              columnCount={columnCount}
              viewportStyle={tableStateViewportStyle}
              icon={<Inbox className='size-5' />}
              title="No data"
              message={emptyMessage}
            />
          )}
        </TableBody>
        {hasFooter ? (
          <TableFooter>
            {footerGroups.map((footerGroup) => (
              <TableRow key={footerGroup.id}>
                {footerGroup.headers.map((header) => (
                  <TableCell
                    key={header.id}
                    colSpan={header.colSpan}
                    style={getPinnedOverlayStyle(
                      header.column,
                      header.colSpan > 1
                        ? undefined
                        : fixedColumnWidth(header.column, columnWidths),
                    )}
                    className={cn(
                      'bg-muted/50 font-medium',
                      getPinnedBoundaryClassName(header.column, hasHorizontalOverflow),
                      header.column.columnDef.meta?.footerClassName,
                    )}
                  >
                    {renderColumnLabel(header, 'footer')}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableFooter>
        ) : null}
      </Table>
    </RowActionMenusContext.Provider>
  );

  return (
    <ColumnValueOverride registry={columnValues}>
      <CustomCellRenderContext.Provider value={table.options}>
        <div className={cn('w-full min-w-0 max-w-full overflow-hidden rounded-md border bg-card', className)}>
          {renderHeader ? (
            <div className={cn('border-b px-4 py-3', headerClassName)}>{renderHeader(table)}</div>
          ) : null}
          <div className='w-full min-w-0 max-w-full overflow-x-auto'>
            {enableDragContext ? (
              <AppTableDragContext
                modifiers={isTreeMode && tree?.allowRowReparent ? undefined : verticalDragModifiers}
                collisionDetection={isTreeMode && !tree?.allowRowReparent
                  ? (args) => args.pointerCoordinates ? pointerWithin(args) : closestCenter(args)
                  : closestCenter}
                onDragStart={handleDragStart}
                onDragOver={onRowReorderOver ? ({ over }) => onRowReorderOver(over ? String(over.id) : null) : undefined}
                onDragCancel={handleDragCancel}
                onDragEnd={(event) => {
                  try {
                    handleDragEnd(event);
                  } finally {
                    onRowReorderFinish?.();
                  }
                }}
              >
                {tableContent}
                <DragOverlay>
                  {activeDragRow ? (
                    <div className='overflow-hidden rounded-md border bg-background shadow-xl'>
                      <Table style={tableLayoutStyle} className={tableLayoutClassName}>
                        <AppTableColGroup columns={visibleColumns} columnWidths={columnWidths} />
                        <TableBody>
                          <AppTableRow
                            {...bodyRowProps}
                            {...rowState(activeDragRow)}
                            row={activeDragRow}
                            isReorderDisabled={!canReorderRows}
                            className={rowClassName?.(activeDragRow.original)}
                          />
                        </TableBody>
                      </Table>
                    </div>
                  ) : null}
                </DragOverlay>
              </AppTableDragContext>
            ) : tableContent}
          </div>
        </div>
      </CustomCellRenderContext.Provider>
    </ColumnValueOverride>
  );
}
