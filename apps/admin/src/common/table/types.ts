import type {
  ColumnDef,
  ColumnOrderState,
  ExpandedState,
  OnChangeFn,
  Row,
  RowData,
  RowSelectionState,
  SortingState,
  Table as ReactTable,
  VisibilityState,
} from '@tanstack/react-table';
import type { ReactNode } from 'react';

import type { ColumnValueRegistry } from '@admin/common/data/column-value';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    label?: string;
    agentText?: false;
    agentActions?: boolean;
    pin?: 'left' | 'right';
    className?: string;
    headerClassName?: string;
    footerClassName?: string;
    autoWidth?: boolean;
    /** Let the column grow with its content instead of a fixed width. */
    fitContent?: boolean;
    columnIndex?: number;
    /** Render this column through the column value registry when cell is omitted. */
    valueType?: string;
    valueContext?: {
      fields?: readonly unknown[];
      summaryLabel?: string;
      labels?: ReadonlyMap<string, string>;
      images?: ReadonlyMap<string, string>;
      assets?: ReadonlyMap<string, unknown>;
      previews?: ReadonlyMap<string, unknown>;
    };
  }
}

export type AppTableColumnDef<TData extends RowData, TValue = unknown> = ColumnDef<
  TData,
  TValue
>;

export interface AppTableTreeOptions<TData extends RowData> {
  getSubRows?: (row: TData) => TData[] | undefined;
  getRowCanExpand?: (row: TData, tableRow: Row<TData>) => boolean;
  expanded?: ExpandedState;
  defaultExpanded?: ExpandedState;
  onExpandedChange?: OnChangeFn<ExpandedState>;
  onLoadChildren?: (row: TData, tableRow: Row<TData>) => Promise<void> | void;
  shouldLoadChildren?: (row: TData, tableRow: Row<TData>) => boolean;
  isRowLoading?: (row: TData, tableRow: Row<TData>) => boolean;
  indentSize?: number;
  allowRowReparent?: boolean;
  enableSubRowSelection?: boolean;
  renderBranchFooter?: (row: TData) => ReactNode;
}

export interface AppTableExpandableOptions<TData extends RowData> {
  expanded?: ExpandedState;
  defaultExpanded?: ExpandedState;
  onExpandedChange?: OnChangeFn<ExpandedState>;
  getRowCanExpand?: (row: TData, tableRow: Row<TData>) => boolean;
  /** Clicking the row toggles the expanded detail. Selection stays on the checkbox. */
  expandOnRowClick?: boolean;
  renderExpandedContent: (row: TData, tableRow: Row<TData>) => ReactNode;
}

export interface AppTableDataReorderMeta<TData extends RowData> {
  activeId: string;
  overId: string;
  activeRow: TData;
  overRow: TData;
  isTreeMode: boolean;
  horizontalOffset: number;
}

export interface AppTableProps<TData extends RowData> {
  data: readonly TData[];
  columns: AppTableColumnDef<TData>[];
  getRowId?: (originalRow: TData, index: number, parent?: Row<TData>) => string;
  rowKeysArePositional?: boolean;
  emptyMessage?: ReactNode;
  errorMessage?: ReactNode;
  renderHeader?: (table: ReactTable<TData>) => ReactNode;
  className?: string;
  headerClassName?: string;
  tableClassName?: string;
  enableColumnPinning?: boolean;
  pinColumnsOnNarrow?: boolean;
  /** Keep drag, selection, and expander columns pinned. Tree rows turn this off so only the actions column stays fixed. */
  pinUtilityColumns?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  loadingRowCount?: number;
  enableRowReorder?: boolean;
  disableRowReorder?: boolean;
  /** Keep row drag available while a column sort is active. The caller decides when that order can be dragged. */
  keepReorderWhileSorted?: boolean;
  onRowReorderStart?: (rowId: string) => void;
  onRowReorderOver?: (rowId: string | null) => void;
  onRowReorderFinish?: () => void;
  onDataReorder?: (
    nextData: TData[],
    meta: AppTableDataReorderMeta<TData>,
  ) => void;
  enableRowSelection?: boolean | ((row: TData, tableRow: Row<TData>) => boolean);
  enableMultiRowSelection?: boolean;
  /** Disable selection controls without changing which rows are selected. */
  rowSelectionDisabled?: boolean | (() => boolean);
  selectRowOnClick?: boolean;
  /** Double-click a row to open it. Clicks on buttons and the drag handle stay on those controls. */
  onRowDoubleClick?: (row: Row<TData>) => void;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  rowClassName?: (row: TData) => string | undefined;
  sorting?: SortingState;
  sortingDisabled?: boolean;
  onSortingChange?: OnChangeFn<SortingState>;
  manualSorting?: boolean;
  columnVisibility?: VisibilityState;
  onColumnVisibilityChange?: OnChangeFn<VisibilityState>;
  columnOrder?: ColumnOrderState;
  onColumnOrderChange?: OnChangeFn<ColumnOrderState>;
  tree?: AppTableTreeOptions<TData>;
  expandable?: AppTableExpandableOptions<TData>;
  /** Overrides the app column value registry for this table. */
  columnValues?: ColumnValueRegistry;
}

export interface AppTableColumnHeaderProps {
  column: {
    getCanSort: () => boolean;
    getIsSorted: () => false | 'asc' | 'desc';
    toggleSorting: (desc?: boolean) => void;
    clearSorting: () => void;
  };
  title: ReactNode;
  className?: string;
  allowSortReset?: boolean;
  /** First click uses this direction. Created time starts at newest. */
  firstDirection?: "asc" | "desc";
  sortCycle?: "desc-asc-none";
}
