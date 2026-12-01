import { z } from "zod";
import type { Row, RowData, Table } from "@tanstack/react-table";
import type { TableAgentCell, TableRowAction } from "./agent-cells.ts";
import { agentActionKeyLimit, agentActionKeys } from "../agent/action-keys.ts";
import { takeAgentResultPage } from "../agent/result-page.ts";
import { preparePageAction, type PageAgent } from "../agent/runtime.ts";

const inspectionLimit = 50;
const offsetSchema = z.number().int().min(0).optional();
const rowKeySchema = z.string().min(1).max(agentActionKeyLimit);

const inspectAction = preparePageAction({
  readOnly: true,
  description: "Read visible row keys, selectable rows, expansion states, selected keys, and columns. Use the returned keys for this table's actions. Keys starting with @row: are temporary tool references. Each list defaults to 50 items. Use the next offsets for longer lists.",
  input: z.strictObject({
    rowOffset: offsetSchema,
    selectedOffset: offsetSchema,
    columnOffset: offsetSchema,
    limit: z.number().int().min(1).max(inspectionLimit).optional(),
  }),
});

const readRowsAction = preparePageAction({
  readOnly: true,
  description: "Read displayed cell text for selected rows, or pass visible rowKeys from inspect to read specific rows. Positional keys are available for explicit current-view reads only. Use the returned offsets for longer results.",
  input: z.strictObject({
    rowKeys: z.array(rowKeySchema).max(10).optional(),
    rowOffset: offsetSchema, columnOffset: offsetSchema,
    limit: z.number().int().min(1).max(10).optional(),
  }),
});

const readRowActionsAction = preparePageAction({
  readOnly: true,
  description: "Discover actions shown for table rows, including items in closed row menus and whether each control is disabled. Pass rowKeys from inspect for specific rows, or omit them to read selected rows (visible rows when none are selected). Use a separately registered page action to execute an operation.",
  input: z.strictObject({
    rowKeys: z.array(rowKeySchema).max(10).optional(),
    rowOffset: offsetSchema,
    actionOffset: offsetSchema,
    limit: z.number().int().min(1).max(10).optional(),
  }),
});

const setRowSelectedAction = preparePageAction({
  interfaceOnly: true,
  title: "Select table row",
  description: "Select or deselect a visible row using a key from selectableRowKeys. Applies the table’s single- or multi-select behavior with descendant cascading disabled.",
  input: z.strictObject({ rowKey: rowKeySchema, selected: z.boolean() }),
  output: z.strictObject({ rowKey: rowKeySchema, requestedSelected: z.boolean(), selectionMode: z.enum(["multiple", "single"]) }),
});

const setRowExpandedAction = preparePageAction({
  interfaceOnly: true,
  description: "Expand or collapse an available visible row. Use a row key from the expansion list. Expanding a tree row can load children.",
  input: z.strictObject({ rowKey: rowKeySchema, expanded: z.boolean() }),
});

const sortAction = preparePageAction({
  interfaceOnly: true,
  description: "Sort this table by one visible sortable column.",
  input: z.strictObject({ columnKey: z.string().min(1).max(256), direction: z.enum(["asc", "desc"]) }),
});

function nextOffset(length: number, offset: number, limit: number) {
  return offset + limit < length ? offset + limit : null;
}

export function isTableActionColumn(id: string, configured?: boolean) {
  return id === "actions" || configured === true;
}

export function tableAgent<Data extends RowData>(
  table: Table<Data>,
  { loading, error, canSelect, canSort, isSelectionLocked, hasStableRowKey, setRowExpanded, isRowExpanding, isUtilityColumn, readCells, readRowActions }: {
    loading: boolean;
    error: boolean;
    canSelect: boolean;
    canSort: boolean;
    isSelectionLocked?: () => boolean;
    hasStableRowKey?: (row: Data) => boolean;
    setRowExpanded?: (row: Row<Data>, expanded: boolean, signal: AbortSignal) => Promise<boolean>;
    isRowExpanding?: (row: Row<Data>) => boolean;
    isUtilityColumn?: (id: string) => boolean;
    readCells?: (rows: readonly string[], columns: readonly string[]) => ReadonlyMap<string, readonly TableAgentCell[]>;
    readRowActions?: (rows: readonly string[]) => ReadonlyMap<string, readonly TableRowAction[]>;
  },
): PageAgent {
  const rows = loading || error ? [] : table.getRowModel().rows;
  const columns = table.getVisibleLeafColumns();
  const rowKeyCounts = new Map<string, number>();
  for (const { id } of table.getCoreRowModel().flatRows) rowKeyCounts.set(id, (rowKeyCounts.get(id) ?? 0) + 1);
  const uniqueRows = rows.filter(({ id }) => id.length > 0 && rowKeyCounts.get(id) === 1);
  const stableRows = uniqueRows.filter(({ original }) => hasStableRowKey?.(original) ?? true);
  const selectableRows = canSelect && !isSelectionLocked?.() ? stableRows.filter((row) => row.getCanSelect()) : [];
  const selectableKeys = new Set(selectableRows.map(({ id }) => id));
  const expandableRows = setRowExpanded ? stableRows.filter((row) => row.getCanExpand()) : [];
  const expandableKeys = new Set(expandableRows.map(({ id }) => id));
  const rowSelection = table.getState().rowSelection;
  const selectedKeys = Object.keys(rowSelection).filter((id) => rowSelection[id]);
  const { reference, resolve } = agentActionKeys(table, "@row:", [...rows.map(({ id }) => id), ...selectedKeys]);
  const selected = selectedKeys.map(reference);
  const context = { loading, error, visibleRows: rows.length, selectedCount: selected.length };
  const actions: Record<string, PageAgent["actions"][string]> = {
    inspect: inspectAction(
      ({ rowOffset = 0, selectedOffset = 0, columnOffset = 0, limit = inspectionLimit }) => {
        const candidates = rows.slice(rowOffset, rowOffset + limit).map((row) => {
          const rowKey = reference(row.id);
          return {
            rowKey,
            selectableKey: selectableKeys.has(row.id) ? rowKey : undefined,
            expansion: expandableKeys.has(row.id) ? {
              rowKey, expanded: row.getIsExpanded(), loading: isRowExpanding?.(row) ?? false,
            } : undefined,
          };
        });
        const listedRows = takeAgentResultPage(candidates, 0, limit, 14_000).items;
        const selectedPage = takeAgentResultPage(selected, selectedOffset, limit, 7500);
        const columnCandidates = columns.slice(columnOffset, columnOffset + limit).map((column) => ({
          key: column.id,
          canSort: !loading && !error && canSort && column.getCanSort(),
          sort: column.getIsSorted() || null,
        }));
        const listedColumns = takeAgentResultPage(columnCandidates, 0, limit, 6000).items;
        return { status: "ok", output: {
          ...context,
          rowKeys: listedRows.map(({ rowKey }) => rowKey),
          selectableRowKeys: listedRows.flatMap(({ selectableKey }) => selectableKey ? [selectableKey] : []),
          expansion: listedRows.flatMap(({ expansion }) => expansion ? [expansion] : []),
          selectedKeys: selectedPage.items,
          columns: listedColumns,
          nextRowOffset: nextOffset(rows.length, rowOffset, listedRows.length),
          nextSelectedOffset: selectedPage.nextOffset,
          nextColumnOffset: nextOffset(columns.length, columnOffset, listedColumns.length),
        } };
      },
    ),
  };
  if (readCells && !loading && !error) actions.readRows = readRowsAction(
    ({ rowKeys, rowOffset = 0, columnOffset = 0, limit = 10 }) => {
      const requested = rowKeys ? [...new Set(rowKeys)] : selected;
      const page = requested.slice(rowOffset, rowOffset + limit).map((rowKey) => ({ rowKey, id: resolve(rowKey) }));
      const stableKeys = new Set(stableRows.map(({ id }) => id));
      const readableKeys = rowKeys === undefined ? stableKeys : new Set(uniqueRows.map(({ id }) => id));
      const readableColumns = columns.filter(({ id, columnDef: { meta } }) =>
        !isUtilityColumn?.(id) && !isTableActionColumn(id, meta?.agentActions) && meta?.agentText !== false,
      );
      const columnPage = readableColumns.slice(columnOffset, columnOffset + 8);
      const columnKeys = columnPage.map(({ id }) => id);
      const values = readCells(page.flatMap(({ id }) => id && readableKeys.has(id) ? [id] : []), columnKeys);
      const result = takeAgentResultPage(page.map(({ rowKey, id }) => ({
        rowKey, cells: id ? values.get(id) : undefined,
        ...(id && !stableKeys.has(id) ? { stableRowKey: false as const } : {}),
      })), 0, limit, 22_000).items;
      return { status: "ok", output: {
        selectedCount: selected.length,
        columns: columnPage.map(({ id, columnDef }) => ({
          key: id,
          label: (columnDef.meta?.label || (typeof columnDef.header === "string" ? columnDef.header : id)).slice(0, 180),
        })),
        rows: result.flatMap(({ cells, ...row }) => cells ? [{ ...row, cells }] : []),
        unavailableRowKeys: result.flatMap(({ rowKey, cells }) => cells ? [] : [rowKey]),
        nextRowOffset: nextOffset(requested.length, rowOffset, result.length),
        nextColumnOffset: nextOffset(readableColumns.length, columnOffset, 8),
      } };
    },
  );
  if (readRowActions && !loading && !error) actions.readRowActions = readRowActionsAction(
    ({ rowKeys, rowOffset = 0, actionOffset = 0, limit = 5 }) => {
      const visibleKeys = new Set(uniqueRows.map(({ id }) => id));
      const stableKeys = new Set(stableRows.map(({ id }) => id));
      const requested = rowKeys ? [...new Set(rowKeys)] : selected.length ? selected : [...visibleKeys].map(reference);
      const page = requested.slice(rowOffset, rowOffset + limit).map((rowKey) => ({ rowKey, id: resolve(rowKey) }));
      const described = readRowActions(page.flatMap(({ id }) =>
        id && visibleKeys.has(id) && (rowKeys !== undefined || !selected.length || stableKeys.has(id)) ? [id] : [],
      ));
      const result = takeAgentResultPage(page.map(({ rowKey, id }) => {
        const items = id ? described.get(id) : undefined;
        return {
          rowKey, stableRowKey: Boolean(id && stableKeys.has(id)),
          details: items && takeAgentResultPage(items, actionOffset, 10, 9000),
        };
      }), 0, limit, 22_000).items;
      return { status: "ok", output: {
        rows: result.flatMap(({ rowKey, stableRowKey, details }) =>
          details ? [{
            rowKey, stableRowKey,
            actions: details.items,
            nextActionOffset: details.nextOffset,
          }] : [],
        ),
        unavailableRowKeys: result.flatMap(({ rowKey, details }) => details ? [] : [rowKey]),
        nextRowOffset: nextOffset(requested.length, rowOffset, result.length),
      } };
    },
  );
  if (selectableRows.length) actions.setRowSelected = setRowSelectedAction(
    ({ rowKey, selected }) => {
      const key = resolve(rowKey);
      const row = selectableRows.find(({ id }) => id === key);
      if (!row?.getCanSelect() || isSelectionLocked?.()) return { status: "unavailable" };
      row.toggleSelected(selected, { selectChildren: false });
      return { status: "ok", outcome: "requested", output: { rowKey, requestedSelected: selected, selectionMode: row.getCanMultiSelect() ? "multiple" : "single" } };
    },
  );
  if (setRowExpanded && expandableRows.some((row) => !isRowExpanding?.(row))) actions.setRowExpanded = setRowExpandedAction(
    async ({ rowKey, expanded }, signal) => {
      const key = resolve(rowKey);
      const row = expandableRows.find(({ id }) => id === key);
      if (!row || isRowExpanding?.(row) || !await setRowExpanded(row, expanded, signal)) return { status: "unavailable" };
      return { status: "ok", output: { rowKey, requestedExpanded: expanded } };
    },
  );
  if (!loading && !error && canSort && columns.some((column) => column.getCanSort())) actions.sort = sortAction(
    ({ columnKey, direction }) => {
      const column = columns.find(({ id }) => id === columnKey);
      if (!column?.getCanSort()) return { status: "unavailable" };
      column.toggleSorting(direction === "desc", false);
      return { status: "ok", output: { columnKey, requestedDirection: direction } };
    },
  );
  return { context, actions };
}
