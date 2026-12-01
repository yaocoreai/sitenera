import { DataViewAgentContext, useComponentAgent } from "../agent/components";
import { dataAgent } from "./agent";
import { useEffect, useId, useRef, useState } from "react";
import { useInRouterContext } from "react-router";
import type { RowData } from "@tanstack/react-table";
import type { DefaultValues, FieldValues, UseFormReturn } from "react-hook-form";

import { AppDataFilterForm } from "@admin/common/data/data-filter-form";
import { readDataFilters, readMountedFilterState } from "./data-filter-agent";
import { restoreLocalFilterValues } from "@admin/common/data/data-filter-search";
import { validateDataFilterValues } from "@admin/common/data/data-filter-validation";
import { AppDataCursorPagination } from "@admin/common/data/data-cursor-pagination";
import { AppDataPagination } from "@admin/common/data/data-pagination";
import { AppDataToolbar } from "@admin/common/data/data-toolbar";
import type { AppDataViewFilterFormProps, AppDataViewProps } from "@admin/common/data/types";
import { useAppDataFilterQuery } from "@admin/common/data/use-data-filter-query";
import { sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { AppTable } from "@admin/common/table";
import { cn } from "@admin/common/utils/style";

function QueryDataView<TValues extends FieldValues, TData extends RowData>({
  filterForm,
  ...props
}: AppDataViewProps<TValues, TData> & {
  filterForm: Extract<AppDataViewFilterFormProps<TValues>, { query?: never }>;
}) {
  const [defaults] = useState(() => filterForm.defaultValues as TValues);
  const query = useAppDataFilterQuery({ urlQuery: filterForm.urlQuery, defaults, fields: filterForm.fields });
  const { defaultValues, disabled, fields, onSubmit, onReset, schema } = filterForm;
  const [resolved, setResolved] = useState<{ search: string; values: TValues }>();
  const appliedQuery = useRef({ search: undefined as string | undefined, values: defaults, schema });
  useEffect(() => {
    const previous = appliedQuery.current;
    if (disabled || (previous.search === query.search && previous.schema === schema
      && sameFormObjectDraftValue(previous.values, query.urlValues))) return;

    let superseded = false;
    const restored = restoreLocalFilterValues(query.urlValues, defaultValues, fields);
    function apply(values: TValues) {
      if (superseded) return;
      appliedQuery.current = { search: query.search, values: query.urlValues, schema };
      if (onSubmit) {
        if (!sameFormObjectDraftValue(values, defaultValues)) void onSubmit(values);
      } else if (query.search !== undefined) {
        setResolved({ search: query.search, values });
      }
    }
    if (schema && query.search !== undefined && (!onSubmit || !sameFormObjectDraftValue(restored, defaultValues))) {
      const fallback = restoreLocalFilterValues(defaults, defaultValues, fields);
      void validateDataFilterValues(schema, restored, fallback, fields).then(apply);
    } else {
      apply(restored);
    }
    return () => { superseded = true; };
  }, [defaultValues, defaults, disabled, fields, onSubmit, query.search, query.urlValues, schema]);

  const validated = resolved && resolved.search === query.search ? resolved.values : defaultValues;
  const formValues = onSubmit ? defaultValues
    : restoreLocalFilterValues(validated, query.values, fields) as DefaultValues<TValues>;
  return (
    <DataView
      {...props}
      initialFilterVisible={props.initialFilterVisible ?? (query.search !== undefined)}
      filterForm={{
        ...filterForm,
        defaultValues: formValues,
        onSubmit: (nextValues, event) => {
          query.setValues(nextValues);
          return onSubmit?.(nextValues, event);
        },
        onReset: (currentValues, form) => {
          if (onReset) onReset(currentValues, form);
          else void onSubmit?.(defaults);
          form.reset(defaults);
          query.reset();
        },
      }}
    />
  );
}

export function AppDataView<
  TValues extends FieldValues = FieldValues,
  TData extends RowData = RowData,
>({ agentLabel, ...props }: AppDataViewProps<TValues, TData>) {
  const inRouter = useInRouterContext();
  const id = useId();
  const { filterForm } = props;
  const label = agentLabel?.trim().slice(0, 160) || undefined;
  return (
    <DataViewAgentContext.Provider value={label ? { id, label } : { id }}>
      {inRouter && filterForm && !filterForm.query && filterForm.urlQuery !== false
        ? <QueryDataView {...props} filterForm={filterForm} />
        : <DataView {...props} />}
    </DataViewAgentContext.Provider>
  );
}

function DataView<
  TValues extends FieldValues = FieldValues,
  TData extends RowData = RowData,
>({
  filterSummary,
  filterForm,
  toolbar,
  table,
  content,
  pagination,
  cursorPagination,
  initialFilterVisible = false,
  className,
  contentClassName,
  columnValues,
}: AppDataViewProps<TValues, TData>) {
  const [isFilterVisible, setIsFilterVisible] = useState(initialFilterVisible);
  const filterDraft = useRef<UseFormReturn<TValues>>(null);
  const filterPanel = useRef<HTMLDivElement>(null);
  const batchSelection = toolbar?.selection;
  const hasBatchActions = (batchSelection?.actions?.length ?? 0) > 0;
  const hasFooter = Boolean(pagination || cursorPagination);
  const footerSelection =
    hasBatchActions && hasFooter ? batchSelection : undefined;
  const toolbarSelection = footerSelection ? undefined : toolbar?.selection;

  useComponentAgent("data", () => dataAgent({
    filterVisible: filterForm ? isFilterVisible : undefined,
    filterCount: filterForm ? toolbar?.filterCount : undefined,
    filterInspection: filterForm
      ? readDataFilters(
        filterForm,
        isFilterVisible,
        () => filterDraft.current?.getValues(),
        (name) => filterDraft.current?.getFieldState(name).error,
        () => readMountedFilterState(filterPanel.current),
      )
      : undefined,
    selectedCount: batchSelection?.count ?? pagination?.selectedCount,
  }), Boolean(filterForm || batchSelection));

  return (
    <div className={cn("min-w-0", className)}>
      <div className={cn("min-w-0 space-y-5", contentClassName)}>
        {filterSummary ? (
          <div className="flex flex-wrap gap-2">{filterSummary}</div>
        ) : null}

        {toolbar ? (
          <AppDataToolbar
            {...toolbar}
            selection={toolbarSelection}
            isFilterVisible={isFilterVisible}
            onToggleFilter={
              toolbar.showFilterToggle
                ? () => setIsFilterVisible((current) => !current)
                : undefined
            }
          />
        ) : null}

        {filterForm && isFilterVisible ? (
          <AppDataFilterForm {...filterForm} draftRef={filterDraft} panelRef={filterPanel} />
        ) : null}

        {content ?? (table ? <AppTable<TData> {...table} columnValues={columnValues ?? table.columnValues} /> : null)}

        {pagination ? (
          <AppDataPagination
            {...pagination}
            selection={footerSelection ?? pagination.selection}
          />
        ) : null}
        {cursorPagination ? (
          <AppDataCursorPagination
            {...cursorPagination}
            selection={
              pagination
                ? cursorPagination.selection
                : (footerSelection ?? cursorPagination.selection)
            }
          />
        ) : null}
      </div>
    </div>
  );
}
