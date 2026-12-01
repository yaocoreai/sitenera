import { parseCmsColumnForm } from "../contract/field-key.ts";
import { isCmsTableRow, isCmsTableValue } from "../contract/table-value.ts";

export type ResolvedTableColumn = Readonly<{ id?: string; label: string }>;

export function resolveTableColumnDefinitions(
  columns: readonly string[],
  columnForm: string | undefined,
  fieldName: string,
  formValues: unknown,
  sourceFieldName?: string,
): readonly ResolvedTableColumn[] {
  const source = parseCmsColumnForm(columnForm);
  if (!source) return columns.map((label) => ({ label }));
  const parent = fieldName.split(".").slice(0, -1);
  const value = readPath(formValues, [...parent, sourceFieldName ?? source.field]);
  if (!source.key) {
    if (typeof value === "string") return [{ label: value }];
    return Array.isArray(value) && value.every((item) => typeof item === "string")
      ? value.map((label) => ({ label }))
      : [];
  }
  return Array.isArray(value) && value.every((item) => isRecord(item) && typeof item[source.key!] === "string")
    ? value.map((item) => ({
        ...((typeof item.id === "string" && item.id) ? { id: item.id } : {}),
        label: String(item[source.key!]),
      }))
    : [];
}

export function resolveTableColumns(
  columns: readonly string[],
  columnForm: string | undefined,
  fieldName: string,
  formValues: unknown,
  sourceFieldName?: string,
): readonly string[] {
  return resolveTableColumnDefinitions(columns, columnForm, fieldName, formValues, sourceFieldName).map((column) => column.label);
}

export function reconcileTableColumns(
  value: unknown,
  previousColumns: readonly ResolvedTableColumn[],
  nextColumns: readonly ResolvedTableColumn[],
): string[][] {
  const rows = normalizeTableRows(value, previousColumns.length);
  const counts = new Map<string, number>();
  previousColumns.forEach((column) => {
    if (column.id) counts.set(column.id, (counts.get(column.id) ?? 0) + 1);
  });
  const indexes = new Map<string, number>();
  previousColumns.forEach((column, index) => {
    if (column.id && counts.get(column.id) === 1) indexes.set(column.id, index);
  });
  const usePositionFallback = previousColumns.every((column) => !column.id);
  return rows.map((row) => nextColumns.map((column, index) => {
    const previousIndex = column.id ? indexes.get(column.id) : undefined;
    if (previousIndex !== undefined) return row[previousIndex] ?? "";
    if ((!column.id || usePositionFallback) && index < row.length) return row[index] ?? "";
    return "";
  }));
}

function readPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const part of path) {
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeTableRows(value: unknown, width: number): string[][] {
  if (isCmsTableValue(value, width)) return value as string[][];
  if (!Array.isArray(value)) return [];
  return value.flatMap((row: unknown) => isCmsTableRow(row, width) ? [[...row]] : []);
}
