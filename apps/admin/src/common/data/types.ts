import type { ReactNode } from "react";
import type {
  DefaultValues,
  FieldValues,
  SubmitHandler,
  UseFormReturn,
} from "react-hook-form";
import type {
  ColumnOrderState,
  RowData,
  VisibilityState,
} from "@tanstack/react-table";
import type { z } from "zod";

import type {
  AppFormAction,
  AppFormLayout,
  AppFormResetHandler,
  FormControlRegistry,
  FormFieldSchema,
} from "@admin/common/form/types";
import type { ColumnValueRegistry } from "@admin/common/data/column-value";
import type { AppTableColumnDef, AppTableProps } from "@admin/common/table";

export type AppDataButtonVariant =
  "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";

export type AppDataButtonSize =
  "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";

export interface AppDataToolbarAction {
  key: string;
  label: ReactNode;
  icon?: ReactNode;
  variant?: AppDataButtonVariant;
  size?: AppDataButtonSize;
  disabled?: boolean;
  /** Empty selection still leaves this action available. Defaults to requiring a selection. */
  requiresSelection?: boolean;
  onClick?: () => void | Promise<void>;
}

export interface AppDataToolbarSelectionProps {
  count: number;
  label?: ReactNode;
  actions?: AppDataToolbarAction[];
  clearLabel?: ReactNode;
  onClear?: () => void | Promise<void>;
}

export interface AppDataToolbarProps {
  left?: ReactNode;
  right?: ReactNode;
  leftActions?: AppDataToolbarAction[];
  rightActions?: AppDataToolbarAction[];
  selection?: AppDataToolbarSelectionProps;
  showFilterToggle?: boolean;
  isFilterVisible?: boolean;
  onToggleFilter?: () => void;
  filterToggleLabel?: ReactNode;
  filterCount?: number;
  className?: string;
}

export interface AppDataFilterQuery<TValues> {
  values: TValues;
  setValues: (values: TValues) => void;
  reset: () => void;
}

export type AppDataFilterUrlQuery = boolean | string;

export type AppDataFilterFormProps<
  TValues extends FieldValues = FieldValues,
> = {
  schema?: z.ZodType<TValues>;
  fields: FormFieldSchema<TValues>[];
  controls?: FormControlRegistry;
  layout?: AppFormLayout;
  actions?: AppFormAction<TValues>[];
  submitLabel?: string;
  resetLabel?: string;
  className?: string;
  formClassName?: string;
  fieldsClassName?: string;
  actionsClassName?: string;
  onSubmit?: SubmitHandler<TValues>;
  onReset?: AppFormResetHandler<TValues>;
  onValuesChange?: (values: TValues, form: UseFormReturn<TValues>) => void;
  disabled?: boolean;
} & (
  | { defaultValues: DefaultValues<TValues>; query?: never }
  | { defaultValues?: never; query: AppDataFilterQuery<TValues> }
);

export type AppDataViewFilterFormProps<TValues extends FieldValues> =
  | (Extract<AppDataFilterFormProps<TValues>, { query?: never }> & { urlQuery?: AppDataFilterUrlQuery })
  | (Extract<AppDataFilterFormProps<TValues>, { query: AppDataFilterQuery<TValues> }> & { urlQuery?: never });

export interface AppDataPaginationProps {
  total: number;
  selectedCount?: number;
  page: number;
  totalPages: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  isLocked?: () => boolean;
  selection?: AppDataToolbarSelectionProps;
  className?: string;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
}

export interface AppDataCursorPaginationProps {
  total?: number;
  page: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  hasNext: boolean;
  disabled?: boolean;
  isLocked?: () => boolean;
  selection?: AppDataToolbarSelectionProps;
  className?: string;
  onPrevious: () => void;
  onNext: () => void;
  onPageSizeChange?: (pageSize: number) => void;
}

export interface AppDataViewOptionsProps<TData extends RowData> {
  columns: AppTableColumnDef<TData>[];
  columnVisibility: VisibilityState;
  columnOrder?: ColumnOrderState;
  className?: string;
  onColumnVisibilityChange: (nextState: VisibilityState) => void;
  onColumnOrderChange?: (nextOrder: ColumnOrderState) => void;
}

export interface AppDataViewProps<
  TValues extends FieldValues = FieldValues,
  TData extends RowData = RowData,
> {
  agentLabel?: string;
  filterSummary?: ReactNode;
  filterForm?: AppDataViewFilterFormProps<TValues>;
  toolbar?: Omit<AppDataToolbarProps, "isFilterVisible" | "onToggleFilter">;
  table?: AppTableProps<TData>;
  content?: ReactNode;
  pagination?: AppDataPaginationProps;
  cursorPagination?: AppDataCursorPaginationProps;
  initialFilterVisible?: boolean;
  className?: string;
  contentClassName?: string;
  /** Overrides the app column value registry for this list. */
  columnValues?: ColumnValueRegistry;
}
