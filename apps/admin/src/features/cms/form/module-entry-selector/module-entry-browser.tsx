import { ResourcePickerAgent, type PickerGuard } from "@admin/common/agent/picker";
import { definePageAction, type PageActionResult } from "@admin/common/agent/runtime";
import { z } from "zod";
import { siteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import type { CmsCategoryListScope, CmsEntryQueryFilter, CmsEntryReorder } from "@admin/api/modules/cms-entry";
import type { CmsModule } from "@admin/api/modules/cms-module";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { useQuery } from "@tanstack/react-query";
import { requestAppForm } from "@admin/common/form/app-form-load";
import { useAppFormPublication } from "@admin/common/form/registry-context";
import type {
  ColumnOrderState,
  RowSelectionState,
  SortingState,
  Updater,
  VisibilityState,
} from "@tanstack/react-table";

import { AppDataView, AppDataViewOptions, useAppDataFilterQuery } from "@admin/common/data";
import type { AppDataFilterUrlQuery, AppDataToolbarProps } from "@admin/common/data/types";
import type { AppTableColumnDef } from "@admin/common/table";
import { ArrowDown, ArrowUpDown } from "lucide-react";
import { reorderDataByRowId } from "@admin/common/table/table-utils";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { useModuleEntryTree } from "./use-module-entry-tree";
import {
  columnCardImageValue,
  columnLabelSources,
  mergePresentationColumnImages,
  useCmsColumnLabels,
} from "../column-labels";
import { cmsStructuredSummaryInput } from "../setting-fields";
import { useResolvedCmsModuleEntries } from "../resource-context";
import {
  getModuleEntryOptionSchema,
  queryModuleEntryOptions,
  queryModuleEntryAncestorPaths,
} from "./module-entry-selector-api";
import { moduleEntryOptionsKey, moduleEntryTableKey } from "./module-entry-query-keys";
import { createModuleEntrySelectorColumns } from "./module-entry-selector-columns";
import {
  buildCmsQueryFilters,
  cmsEntryQueryColumns,
  countCmsQueryFilters,
  createCmsQueryFilterDefaults,
  createCmsQueryFilterFields,
  type CmsQueryFilterValues,
} from "../query-fields";
import type { ModuleEntryOption } from "./types";

const pageSizeOptions = [10, 20, 50, 100];
const emptyParentPaths = new Map<string, string>();

function selectCategoryList(lists: CmsModule["categoryLists"], filters: readonly CmsEntryQueryFilter[]) {
  const matches = filters.flatMap((filter) => {
    const list = lists?.find((item) => item.field === filter.field && filter.operator === "contains");
    if (!list) return [];
    const value = filter.value;
    const categoryEntryId = typeof value === "string" ? value
      : value && typeof value === "object" && "id" in value && typeof value.id === "string" ? value.id : undefined;
    if (!categoryEntryId) return [];
    const scope: CmsCategoryListScope = { listKey: list.key, categoryEntryId };
    return [{ filter, scope }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

type Props = {
  siteId: string;
  moduleId: string;
  picker?: { apply: () => boolean; cancel: () => void; allowEmpty?: boolean; current?: PickerGuard;
    readBackControl?: () => PageActionResult["readBackControl"] };
  enabled?: boolean;
  requirePage?: boolean;
  defaultStatus?: CmsQueryFilterValues["status"];
  enableRowSelection?: boolean;
  /** Disable selection controls without dropping the current selection. */
  rowSelectionDisabled?: boolean;
  selected?: ReadonlyMap<string, ModuleEntryOption>;
  onSelectedChange?: (selected: Map<string, ModuleEntryOption>) => void;
  multiple?: boolean;
  maximum?: number;
  toolbar?: Omit<AppDataToolbarProps, "isFilterVisible" | "onToggleFilter">;
  extraColumns?: AppTableColumnDef<ModuleEntryOption>[];
  emptyMessage?: string;
  header?: ReactNode;
  initialFilterVisible?: boolean;
  initialSorting?: SortingState;
  pinColumnsOnNarrow?: boolean;
  pinUtilityColumns?: boolean;
  constrainColumnWidth?: boolean;
  showSortOrderColumn?: boolean;
  showCreatedAt?: boolean;
  fallbackOrder?: readonly { field: string; direction: "asc" | "desc" }[];
  routePrefix?: string;
  defaultTemplateKey?: string | null;
  templateNames?: Readonly<Record<string, string>>;
  enableRowReorder?: boolean;
  disableRowReorder?: boolean;
  createdEntryId?: string;
  parentListCreatedAt?: "asc" | "desc";
  onParentFilterChange?: (entryId: string | undefined) => void;
  filterUrlQuery?: AppDataFilterUrlQuery;
  onDataReorder?: (
    entries: ModuleEntryOption[],
    direction: "asc" | "desc",
    movedId: string,
    scope?: Pick<CmsEntryReorder, "parentEntryId" | "createdAtDirection" | "categoryList">,
  ) => void | Promise<{ saved: boolean; anchor: number; located?: boolean } | void>;
};

function singleColumnSort(current: SortingState, updater: Updater<SortingState>) {
  const next = typeof updater === "function" ? updater(current) : updater;
  if (next.length <= 1) return next;
  const added = next.find((item) => !current.some((entry) => entry.id === item.id));
  if (added) return [added];
  const changed = next.find((item) => {
    const previous = current.find((entry) => entry.id === item.id);
    return previous && Boolean(previous.desc) !== Boolean(item.desc);
  });
  return changed ? [changed] : [next[next.length - 1]!];
}

export function ModuleEntryBrowser({
  siteId,
  moduleId,
  picker,
  enabled = true,
  requirePage = false,
  defaultStatus = "active",
  enableRowSelection = false,
  rowSelectionDisabled = false,
  selected,
  onSelectedChange,
  multiple = false,
  maximum = Infinity,
  toolbar,
  extraColumns = [],
  emptyMessage = msg("No Module entries match the current query."),
  header,
  initialFilterVisible = false,
  initialSorting = [],
  pinColumnsOnNarrow = false,
  pinUtilityColumns = false,
  constrainColumnWidth = false,
  showSortOrderColumn = true,
  showCreatedAt = false,
  fallbackOrder,
  routePrefix: routePrefixProp,
  defaultTemplateKey: defaultTemplateKeyProp,
  templateNames,
  enableRowReorder = false,
  disableRowReorder = false,
  createdEntryId,
  parentListCreatedAt,
  onParentFilterChange,
  filterUrlQuery = true,
  onDataReorder,
}: Props) {
  requestAppForm();
  const { ready } = useAppFormPublication();
  const [localFilters, setLocalFilters] = useState<CmsQueryFilterValues>(() =>
    createCmsQueryFilterDefaults(undefined, defaultStatus),
  );
  const [filterResetKey, setFilterResetKey] = useState<string>();
  const [filterModuleId, setFilterModuleId] = useState(moduleId);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]);
  const [sorting, setSorting] = useState<SortingState>(initialSorting);
  const [reorderedItems, setReorderedItems] = useState<
    ModuleEntryOption[] | null
  >(null);
  const reorderToken = useRef(0);
  const reorderLock = useRef<{ token: number; identity: string } | null>(null);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const modulesQuery = useQuery({
    ...siteModulesQueryOptions(siteId),
    enabled: enabled && Boolean(siteId),
  });
  const moduleKeyById = useMemo(
    () => new Map((modulesQuery.data ?? []).map((item) => [item.id, item.key])),
    [modulesQuery.data],
  );
  const listedModule = modulesQuery.data?.find((item) => item.id === moduleId);
  const routePrefix = routePrefixProp ?? listedModule?.routePrefix ?? "";
  const defaultTemplateKey =
    defaultTemplateKeyProp === undefined
      ? listedModule?.defaultTemplateKey
      : defaultTemplateKeyProp;
  const parentModuleKey = listedModule?.parentKey?.trim() || null;
  const treeView = listedModule?.view === "tree" && (!parentModuleKey || parentModuleKey === listedModule.key);
  const treeCreatedAt = listedModule?.listCreatedAt ?? "asc";
  const schemaQuery = useQuery({
    queryKey: ["cms-module-entry-option-schema", moduleId],
    queryFn: () => getModuleEntryOptionSchema(moduleId),
    enabled: enabled && Boolean(moduleId),
  });
  const schemaFingerprint = useMemo(
    () =>
      (schemaQuery.data?.filters ?? [])
        .filter((filter) => !cmsEntryQueryColumns.has(filter.key))
        .map(
          (filter) =>
            `${filter.key}:${filter.control}:${filter.type}:${filter.operators.join(",")}:${(filter.options ?? []).map((option) => `${option.label}:${typeof option.value}:${option.value}`).join(";")}`,
        )
        .join("|"),
    [schemaQuery.data?.filters],
  );
  const parentReferenceKey = parentModuleKey ?? undefined;
  const nextFilterResetKey = `${defaultStatus}\0${moduleId}\0${schemaFingerprint}\0${ready ? "ready" : "pending"}`;
  const resettingFilters = filterResetKey !== nextFilterResetKey;
  if (resettingFilters) {
    setFilterResetKey(nextFilterResetKey);
    setLocalFilters(createCmsQueryFilterDefaults(schemaQuery.data, defaultStatus));
    setPage(1);
    setColumnVisibility({});
    setColumnOrder([]);
    if (filterModuleId !== moduleId) {
      setFilterModuleId(moduleId);
      setSorting(initialSorting);
    }
  }
  const defaultFilters = useMemo(() => createCmsQueryFilterDefaults(schemaQuery.data, defaultStatus),
    [nextFilterResetKey, schemaQuery.data, defaultStatus]);
  const filterFields = useMemo(
    () => createCmsQueryFilterFields(schemaQuery.data, moduleKeyById, { parentModuleKey: parentReferenceKey }),
    [moduleKeyById, parentReferenceKey, ready, schemaQuery.data],
  );
  const filterQuery = useAppDataFilterQuery({
    urlQuery: filterUrlQuery,
    defaults: defaultFilters,
    fields: filterFields,
  });
  const [previousFilterSearch, setPreviousFilterSearch] = useState(filterQuery.search);
  if (previousFilterSearch !== filterQuery.search) {
    setPreviousFilterSearch(filterQuery.search);
    setPage(1);
    setSorting([]);
  }
  const filters = filterUrlQuery === false ? localFilters : filterQuery.values;
  const optionFilters = useMemo(
    () => buildCmsQueryFilters(schemaQuery.data, filters),
    [filters, schemaQuery.data],
  );
  const parentFilter = optionFilters.find((filter) => filter.field === "parentEntryId" && filter.operator === "eq");
  const filteredParentId = typeof parentFilter?.value === "string" ? parentFilter.value : undefined;
  const categorySelection = selectCategoryList(listedModule?.categoryLists, optionFilters);
  const queryFilters = categorySelection ? optionFilters.filter((filter) => filter !== categorySelection.filter) : optionFilters;
  const useCategoryOrder = categorySelection !== undefined;
  const categoryFiltered = schemaQuery.data?.filters.some((field) =>
    field.type === "modules" && field.referenceModuleId &&
    moduleKeyById.get(field.referenceModuleId) === parentModuleKey &&
    optionFilters.some((filter) => filter.field === field.key && filter.operator === "contains"),
  ) ?? false;
  const filterCount = countCmsQueryFilters(filters, schemaQuery.data, defaultStatus);
  const parentOnly = parentListCreatedAt !== undefined && filteredParentId !== undefined && filterCount === 1 && optionFilters.length === 1;
  const categoryOnly = useCategoryOrder && filterCount === 1 && optionFilters.length === 1;
  const reorderBlockedByFilters = filterCount > 0 && !parentOnly && !categoryOnly;
  useEffect(() => {
    onParentFilterChange?.(filteredParentId);
  }, [filteredParentId, onParentFilterChange]);
  useEffect(() => {
    if (!createdEntryId) return;
    setPage(1);
    setSorting([{ id: "createdAt", desc: true }]);
  }, [createdEntryId]);
  const orderBy = useMemo(
    () => {
      const fieldKeys = new Set(
        (schemaQuery.data?.fields ?? [])
          .map((field) => field.key)
          .filter((key) => !cmsEntryQueryColumns.has(key)),
      );
      const mapped = sorting.flatMap((item) => {
        const direction = item.desc ? ("desc" as const) : ("asc" as const);
        if (item.id === "remark") return [{ field: "remark", direction }];
        const field = item.id.startsWith("field:") ? item.id.slice(6) : item.id;
        if (item.id.startsWith("field:")) {
          if (!fieldKeys.has(field)) return [];
        } else if (
          !["id", "status", "parentEntryId", "sortOrder", "createdAt"].includes(field)
        ) {
          return [];
        }
        return [{ field, direction }];
      });
      if (fallbackOrder?.[0]?.field === "sortOrder" && mapped[0]?.field === "createdAt") {
        return [mapped[0], { field: "sortOrder", direction: "desc" as const }];
      }
      if (useCategoryOrder) return mapped;
      if (parentListCreatedAt && mapped[0]?.field === "sortOrder") {
        return [mapped[0], { field: "createdAt", direction: parentListCreatedAt }];
      }
      if (parentListCreatedAt && (filteredParentId || categoryFiltered) && mapped.length === 0) {
        return [{ field: "sortOrder", direction: "desc" as const }, { field: "createdAt", direction: parentListCreatedAt }];
      }
      if (mapped.length > 0) return mapped;
      if (fallbackOrder?.length) return [...fallbackOrder];
      if (enableRowReorder || !showSortOrderColumn) {
        return [{ field: "sortOrder", direction: "asc" as const }];
      }
      return [];
    },
    [categoryFiltered, enableRowReorder, fallbackOrder, filteredParentId, parentListCreatedAt, schemaQuery.data?.fields, showSortOrderColumn, sorting, useCategoryOrder],
  );
  const sortOrderSort = sorting.length === 1 && sorting[0]?.id === "sortOrder";
  const defaultOrder = sorting.length === 0 && fallbackOrder?.[0]?.field === "sortOrder";
  const canDragOrder = categoryOnly ? sorting.length === 0
    : parentOnly ? sorting.length === 0 || (sortOrderSort && sorting[0]?.desc === true) : sortOrderSort || defaultOrder;
  const queryEnabled = enabled && Boolean(moduleId) && !modulesQuery.isLoading && schemaQuery.isFetched
    && !resettingFilters && (!filterQuery.search || ready);
  const showingAllStatuses = defaultStatus !== "all" && filters.status === "all" && filterCount === 1;
  const treeMode = treeView && (filterCount === 0 || showingAllStatuses);
  const tree = useModuleEntryTree(moduleId, filters.status, treeCreatedAt, requirePage, queryEnabled && treeMode);
  const optionsQuery = useQuery({
    queryKey: [
      ...moduleEntryTableKey(moduleId, categorySelection?.scope),
      filters.keyword.trim(),
      filters.status,
      queryFilters,
      orderBy,
      page,
      pageSize,
      requirePage,
    ],
    queryFn: () =>
      queryModuleEntryOptions({
        moduleId,
        ...(filters.keyword.trim() ? { keyword: filters.keyword.trim() } : {}),
        ...(queryFilters.length ? { filters: queryFilters } : {}),
        ...(categorySelection ? { categoryList: categorySelection.scope } : {}),
        ...(orderBy.length ? { orderBy } : {}),
        page,
        pageSize,
        ...(filters.status !== "all" ? { status: filters.status } : {}),
        requirePage,
      }),
    enabled: queryEnabled && !treeMode,
  });
  const listIdentity = `${moduleId}:${page}:${pageSize}:${JSON.stringify(orderBy)}:${JSON.stringify(filters)}:${categorySelection?.scope.listKey ?? ""}`;
  const items = treeMode ? tree.items :
    reorderedItems && reorderLock.current?.identity === listIdentity
      ? reorderedItems
      : (optionsQuery.data?.items ?? []);
  useEffect(() => {
    if (reorderLock.current?.identity === listIdentity) return;
    setReorderedItems(null);
  }, [listIdentity, optionsQuery.data]);
  const parentIds = treeView && !treeMode && parentModuleKey === listedModule?.key
    ? [...new Set(items.flatMap((item) => item.parentEntryId ? [item.parentEntryId] : []))].sort()
    : [];
  const ancestorPaths = useQuery({
    queryKey: [...moduleEntryOptionsKey(moduleId), "ancestor-paths", parentIds],
    queryFn: () => queryModuleEntryAncestorPaths(moduleId, parentIds),
    enabled: queryEnabled && parentIds.length > 0,
  });
  const parentRefs = useMemo(
    () => schemaQuery.data?.module.type && cmsModuleKindHasPages(schemaQuery.data.module.type) && parentReferenceKey
      ? items.flatMap((item) => item.parentEntryId ? [{ reference: parentReferenceKey, id: item.parentEntryId }] : [])
      : [],
    [items, parentReferenceKey, schemaQuery.data?.module.type],
  );
  const parents = useResolvedCmsModuleEntries(parentRefs);
  const columnValues = useMemo(
    () => items.flatMap((item) => [
      ...(schemaQuery.data?.columns ?? []).flatMap((field) => {
        if (!Object.hasOwn(item.fields, field.key)) return [];
        const value = item.fields[field.key];
        const summary = cmsStructuredSummaryInput(field);
        const card = summary && (field.type === "object" || field.type === "array" || field.type === "tree")
          ? columnCardImageValue(field.type, value, summary.fields)
          : [];
        return [...columnLabelSources(field.type, value), ...card];
      }),
      ...(item.presentation.link ? [item.presentation.link] : []),
    ]),
    [items, schemaQuery.data?.columns],
  );
  const labels = useCmsColumnLabels(columnValues);
  const images = useMemo(
    () => mergePresentationColumnImages(items, labels.images),
    [items, labels.images],
  );
  const total = optionsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = resettingFilters ? 1 : page;
  if (!treeMode && optionsQuery.data && visiblePage > totalPages) {
    setPage(totalPages);
  }
  const columns = useMemo(
    () => [
      ...createModuleEntrySelectorColumns(schemaQuery.data, {
        labels: labels.labels,
        images,
        assets: labels.assets,
        previews: labels.previews,
        showSortOrder: showSortOrderColumn,
        showCreatedAt,
        constrainWidth: constrainColumnWidth,
        routePrefix,
        defaultTemplateKey,
        templateNames,
        parentModuleKey: parentReferenceKey,
        parents: parents.data,
        parentPaths: treeView && !treeMode ? ancestorPaths.data ?? emptyParentPaths : undefined,
      }),
      ...extraColumns,
    ],
    [
      ancestorPaths.data,
      constrainColumnWidth,
      extraColumns,
      images,
      labels.assets,
      defaultTemplateKey,
      labels.labels,
      labels.previews,
      parentReferenceKey,
      parents.data,
      ready,
      routePrefix,
      schemaQuery.data,
      showCreatedAt,
      templateNames,
      showSortOrderColumn,
      treeMode,
      treeView,
    ],
  );
  const tableColumns = useMemo<AppTableColumnDef<ModuleEntryOption>[]>(() => {
    if (treeMode) return columns.map((column) => ({ ...column, enableSorting: false }));
    if (fallbackOrder?.[0]?.field !== "sortOrder") return columns;
    return columns.map((column) => column.id === "entry" ? {
      id: "entry",
      ...column,
      header: () => (
        <Button
          type="button"
          variant="ghost"
          className="-ml-3 h-8 px-3 text-sm font-medium text-foreground"
          aria-pressed={defaultOrder}
          title={t("List order")}
          disabled={rowSelectionDisabled || disableRowReorder}
          onClick={() => {
            if (defaultOrder) return;
            setReorderedItems(null);
            setSorting([]);
            setPage(1);
          }}
        >
          <span>{t("Entry")}</span>
          {defaultOrder ? <ArrowDown className="size-4" /> : <ArrowUpDown className="size-4 text-muted-foreground" />}
        </Button>
      ),
    } : column);
  }, [columns, defaultOrder, disableRowReorder, fallbackOrder, rowSelectionDisabled, treeMode]);
  const listQuery = treeMode ? tree.root : optionsQuery;
  const moreButton = (parent: string | null) => tree.hasMore(parent) || tree.errors.has(parent) || tree.pending.has(parent) ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={tree.pending.has(parent) || rowSelectionDisabled}
      onClick={() => void tree.loadMore(parent).catch(() => {})}
    >
      {t(tree.pending.has(parent) ? "Loading" : tree.errors.has(parent) ? "Retry" : msg("Load more"))}
    </Button>
  ) : null;

  const rowSelection = useMemo<RowSelectionState>(() => {
    if (!selected) return {};
    const next: RowSelectionState = {};
    for (const item of items)
      if (selected.has(`${item.moduleKey}:${item.id}`)) next[item.id] = true;
    return next;
  }, [items, selected]);
  const changeSelection = (updater: Updater<RowSelectionState>) => {
    if (rowSelectionDisabled || !onSelectedChange || !selected) return;
    const nextRows =
      typeof updater === "function" ? updater(rowSelection) : updater;
    const next = new Map(selected);
    for (const item of items) {
      const key = `${item.moduleKey}:${item.id}`;
      if (nextRows[item.id]) {
        if (!multiple) {
          onSelectedChange(new Map([[key, item]]));
          return;
        }
        if (next.has(key) || next.size < maximum) next.set(key, item);
      } else next.delete(key);
    }
    onSelectedChange(next);
  };

  function visibleTreeEntries(rows: readonly ModuleEntryOption[]): ModuleEntryOption[] {
    return rows.flatMap((row) => [row, ...(tree.expanded === true || tree.expanded[row.id]
      ? visibleTreeEntries(tree.children(row.id) ?? [])
      : [])]);
  }
  const option = (entry: ModuleEntryOption) => ({
    id: `${entry.moduleKey}:${entry.id}`,
    label: entry.presentation?.title || entry.id,
    kind: "moduleEntry",
    ...(entry.page?.fullPath ? { path: entry.page.fullPath } : {}),
    ...(entry.remark?.trim() ? { remark: entry.remark.trim() } : {}),
  });
  const currentEntries = picker ? (treeMode ? visibleTreeEntries(tree.roots) : items) : [];
  const pickerEntries = new Map(currentEntries.map((entry) => [option(entry).id, entry]));
  const searchEntries = (keyword: string) => {
    setLocalFilters((current) => ({ ...current, keyword }));
    setPage(1);
  };

  return (
    <>
      {header}
      {picker && selected && onSelectedChange && <ResourcePickerAgent
        kind="moduleEntry" target={{ siteId, moduleId, page, keyword: filters.keyword, requirePage }}
        scope="picker" status={!queryEnabled || (listQuery.isFetching && !listQuery.data) ? "loading" : listQuery.isError && !listQuery.data ? "error" : "ready"}
        multiple={multiple} maximum={maximum} candidates={currentEntries.map(option)} selected={[...selected.values()].map(option)}
        current={picker.current} allowEmpty={picker.allowEmpty} apply={picker.apply} cancel={picker.cancel}
        pagination={!treeMode && optionsQuery.data ? { page: visiblePage, totalPages, changePage: setPage } : undefined}
        readBackControl={picker.readBackControl}
        setSelection={(ids) => {
          const next = new Map<string, ModuleEntryOption>();
          for (const id of ids) {
            const entry = pickerEntries.get(id) ?? selected.get(id);
            if (entry) next.set(id, entry);
          }
          onSelectedChange(next);
        }}
        browse={{ search: definePageAction({
          interfaceOnly: true, description: "Search this module picker by keyword, keeping existing selections.",
          input: z.strictObject({ keyword: z.string().trim().max(200) }),
          run: ({ keyword }) => { searchEntries(keyword); return { status: "ok" }; },
        }) }}
      />}
      <AppDataView<CmsQueryFilterValues, ModuleEntryOption>
        key={nextFilterResetKey}
        initialFilterVisible={initialFilterVisible || Boolean(filterQuery.search)}
        filterForm={{
          ...(filterUrlQuery === false ? { defaultValues: localFilters, urlQuery: false as const } : { query: filterQuery }),
          fields: filterFields,
          layout: { columns: { base: 1, md: 2, xl: 3 }, maxWidth: "full" },
          disabled: rowSelectionDisabled,
          onSubmit: async (values) => {
            if (rowSelectionDisabled) return;
            if (filterUrlQuery === false) setLocalFilters(values);
            if ((parentListCreatedAt && values.parentEntryId)
              || selectCategoryList(listedModule?.categoryLists, buildCmsQueryFilters(schemaQuery.data, values))) setSorting([]);
            setPage(1);
          },
          onReset: () => {
            if (rowSelectionDisabled) return;
            if (filterUrlQuery === false) setLocalFilters(defaultFilters);
            setPage(1);
          },
        }}
        toolbar={{
          showFilterToggle: true,
          filterCount,
          ...toolbar,
          ...(toolbar?.right
            ? {
                left: (
                  <>
                    {toolbar.left}
                    {toolbar.right}
                  </>
                ),
              }
            : {}),
          right: (
            <AppDataViewOptions<ModuleEntryOption>
              columns={tableColumns}
              columnVisibility={columnVisibility}
              columnOrder={columnOrder}
              onColumnVisibilityChange={setColumnVisibility}
              onColumnOrderChange={setColumnOrder}
            />
          ),
        }}
        table={{
          data: treeMode ? tree.roots : items,
          columns: tableColumns,
          ...(treeMode ? {
            tree: {
              getSubRows: (item) => tree.children(item.id),
              getRowCanExpand: (item) => item.hasChildren === true && tree.children(item.id)?.length !== 0,
              onLoadChildren: (item) => tree.loadMore(item.id),
              shouldLoadChildren: (item) => !tree.children(item.id),
              isRowLoading: (item) => tree.pending.has(item.id),
              expanded: tree.expanded,
              onExpandedChange: tree.setExpanded,
              enableSubRowSelection: false,
              renderBranchFooter: (item) => moreButton(item.id),
            },
          } : {}),
          getRowId: (item) => item.id,
          isLoading:
            listQuery?.data === undefined &&
            (listQuery?.isLoading === true || modulesQuery.isLoading || schemaQuery.isLoading),
          isError:
            listQuery?.data === undefined &&
            (listQuery?.isError ||
              (schemaQuery.isError && schemaQuery.data === undefined)),
          errorMessage:
            listQuery?.error instanceof Error
              ? listQuery.error.message
              : schemaQuery.error instanceof Error
                ? schemaQuery.error.message
                : msg("Failed to load module entries."),
          emptyMessage,
          enableRowSelection: enableRowSelection && ((item) =>
            !multiple || !selected || selected.size < maximum || selected.has(`${item.moduleKey}:${item.id}`)),
          enableMultiRowSelection: multiple,
          rowSelectionDisabled,
          selectRowOnClick: enableRowSelection,
          ...(enableRowSelection
            ? {
                rowSelection,
                onRowSelectionChange: changeSelection,
              }
            : {}),
          columnVisibility,
          onColumnVisibilityChange: setColumnVisibility,
          columnOrder,
          onColumnOrderChange: setColumnOrder,
          pinColumnsOnNarrow,
          pinUtilityColumns: pinUtilityColumns || enableRowReorder,
          sorting: treeMode ? [] : sorting,
          sortingDisabled: rowSelectionDisabled,
          onSortingChange: (updater) => {
            setReorderedItems(null);
            setSorting((current) => singleColumnSort(current, updater));
            setPage(1);
          },
          manualSorting: true,
          enableRowReorder,
          keepReorderWhileSorted: enableRowReorder && canDragOrder,
          disableRowReorder:
            disableRowReorder ||
            reorderBlockedByFilters ||
            (treeMode ? tree.reordering : enableRowReorder && !canDragOrder),
          onDataReorder: (next, meta) => {
            if (reorderBlockedByFilters || disableRowReorder || reorderLock.current) return;
            if (meta.isTreeMode) {
              const parent = meta.activeRow.parentEntryId;
              const siblings = parent === null ? tree.roots : tree.children(parent);
              if (!siblings || parent !== meta.overRow.parentEntryId) return;
              const ordered = reorderDataByRowId(siblings, meta.activeId, meta.overId, (item) => item.id);
              if (ordered !== siblings && onDataReorder) {
                void tree.reorder(parent, ordered, () =>
                  onDataReorder(ordered, "desc", meta.activeId, { parentEntryId: parent, createdAtDirection: treeCreatedAt }),
                ).catch(() => {});
              }
              return;
            }
            const token = reorderToken.current + 1;
            reorderToken.current = token;
            const identity = listIdentity;
            reorderLock.current = { token, identity };
            setReorderedItems(next);
            const direction = sortOrderSort && sorting[0]?.desc !== true ? "asc" : "desc";
            const locateInListOrder = defaultOrder && !parentOnly && !categoryOnly;
            const scope = categoryOnly && categorySelection ? { categoryList: categorySelection.scope } : parentListCreatedAt ? {
              ...(parentOnly ? { parentEntryId: filteredParentId } : {}),
              createdAtDirection: orderBy[1]?.field === "createdAt" ? orderBy[1].direction : parentListCreatedAt,
            } : undefined;
            void Promise.resolve(onDataReorder?.(next, direction, meta.activeId, scope))
              .then((result) => {
                if (reorderLock.current?.token !== token || !result?.located || !locateInListOrder) return;
                setPage(Math.floor(result.anchor / pageSize) + 1);
              })
              .catch(() => {
                if (reorderLock.current?.token === token) setReorderedItems(null);
              })
              .finally(() => {
                if (reorderLock.current?.token !== token) return;
                reorderLock.current = null;
                setReorderedItems(null);
              });
          },
        }}
        pagination={treeMode ? undefined : {
          total,
          selectedCount: selected?.size,
          page,
          totalPages,
          pageSize,
          pageSizeOptions,
          isLocked: () => rowSelectionDisabled,
          onPageChange: (next) => {
            setPage(next);
          },
          onPageSizeChange: (value) => {
            setPageSize(value);
            setPage(1);
          },
        }}
      />
      {treeMode && tree.hasMore(null) ? <div className="mt-2 flex justify-center">{moreButton(null)}</div> : null}
    </>
  );
}
