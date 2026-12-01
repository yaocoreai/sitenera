import { t, useUiText, msg } from "@admin/common/i18n";
import type { FieldValues } from "react-hook-form";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import { useTrackedFormValues, useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import type { CellContext } from "@tanstack/react-table";
import { MoreHorizontal, Plus } from "lucide-react";
import { toast } from "sonner";

import { AppTable, type AppTableColumnDef } from "@admin/common/table";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@admin/common/ui/alert-dialog";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { Button, buttonVariants } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { Input } from "@admin/common/ui/input";
import { FormControl, FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import {
  EditorExpandButton,
  EditorExpandHost,
} from "@admin/common/form/editor-expand-sheet";
import { copyTextToClipboard, readTextFromClipboard } from "@admin/common/utils/clipboard";
import { normalizeTableRows, reconcileTableColumns, resolveTableColumnDefinitions, type ResolvedTableColumn } from "./table-columns";
import { parseCmsColumnForm } from "../contract/field-key.ts";
import {
  fitSpreadsheetRows,
  parseSpreadsheetText,
  serializeSpreadsheetTsv,
} from "./table-spreadsheet";

type Props = Readonly<{ columns?: readonly string[]; columnForm?: string; columnFormSource?: string }>;
type TableRow = Readonly<{ id: string; cells: string[] }>;
type TableEditorApi = Readonly<{
  disabled?: boolean;
  readRows: () => string[][];
  writeRows: (next: string[][]) => void;
  writeCell: (row: number, column: number, value: string) => void;
}>;

const TableEditorApiContext = createContext<TableEditorApi | null>(null);

function useTableEditorApi() {
  const api = useContext(TableEditorApiContext);
  if (!api) throw new Error(msg("Table editor cells must render inside TableEditor"));
  return api;
}

export function CmsTableControl<TValues extends FieldValues>({ fieldSchema, disabled }: FormControlComponentProps<TValues>) {
  const form = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = (schema.props ?? {}) as Props;
  const [stored, commit] = useStoredFieldValue(form, schema.name);
  const columnSource = columnWatchName(String(schema.name), props.columnForm, props.columnFormSource);
  const formValues = useTrackedFormValues(form, columnSource !== undefined, (name) => columnFieldChanged(name, columnSource));
  const columns = resolveTableColumnDefinitions(props.columns ?? [], props.columnForm, String(schema.name), formValues, props.columnFormSource);
  return (
    <FormFieldScope name={schema.name}>
      <TableEditor schema={schema} field={{ value: stored, onChange: commit }} columns={columns} disabled={disabled} />
    </FormFieldScope>
  );
}

function columnWatchName(fieldName: string, columnForm: string | undefined, sourceFieldName: string | undefined) {
  const source = parseCmsColumnForm(columnForm);
  if (!source) return undefined;
  const parent = fieldName.split(".").slice(0, -1);
  return [...parent, sourceFieldName ?? source.field].join(".");
}

function columnFieldChanged(changedName: string | undefined, watched: string | undefined) {
  if (!watched) return false;
  if (!changedName) return true;
  return changedName === watched || changedName.startsWith(`${watched}.`) || watched.startsWith(`${changedName}.`);
}

function TableEditor({ schema, field, columns, disabled }: Readonly<{
  schema: Readonly<{ label: string; description?: string; required?: boolean }>;
  field: Readonly<{ value: unknown; onChange: (value: unknown, leaf?: { path: string; value: unknown }) => void }>;
  columns: readonly ResolvedTableColumn[];
  disabled?: boolean;
}>) {
  const signature = JSON.stringify(columns);
  const previousColumns = useRef(columns);
  const stableColumns = useRef(columns);
  if (JSON.stringify(stableColumns.current) !== signature) stableColumns.current = columns;
  const resolvedColumns = stableColumns.current;
  const [pendingPaste, setPendingPaste] = useState<string[][] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const fieldRef = useRef(field);
  fieldRef.current = field;

  useEffect(() => {
    if (JSON.stringify(previousColumns.current) === signature) return;
    const next = reconcileTableColumns(fieldRef.current.value, previousColumns.current, resolvedColumns);
    previousColumns.current = resolvedColumns;
    if (JSON.stringify(next) !== JSON.stringify(fieldRef.current.value)) fieldRef.current.onChange(next);
  }, [resolvedColumns, signature]);

  const width = resolvedColumns.length;
  const cellRows = normalizeTableRows(field.value, width);
  const rows = cellRows.map((cells, index) => ({ id: `row-${index}`, cells }));
  const editorApi = useMemo<TableEditorApi>(() => ({
    disabled,
    readRows: () => normalizeTableRows(fieldRef.current.value, width),
    writeRows: (next) => fieldRef.current.onChange(next),
    writeCell: (rowIndex, columnIndex, value) => {
      const current = normalizeTableRows(fieldRef.current.value, width);
      const source = current[rowIndex];
      if (!source || columnIndex < 0 || columnIndex >= width) return;
      const next = current.slice();
      const row = source.slice();
      row[columnIndex] = value;
      next[rowIndex] = row;
      fieldRef.current.onChange(next, { path: `${rowIndex}.${columnIndex}`, value });
    },
  }), [disabled, width]);

  const applyPaste = (parsed: string[][], mode: "overwrite" | "append") => {
    const fitted = fitSpreadsheetRows(parsed, width);
    if (fitted.length === 0) {
      toast.error(t("No spreadsheet data found"));
      return;
    }
    const current = normalizeTableRows(field.value, width);
    field.onChange(mode === "overwrite" ? fitted : [...current, ...fitted]);
    toast.success(mode === "overwrite" ? t("Table replaced") : t("Rows appended"));
  };

  const pasteFromSpreadsheet = async () => {
    try {
      const text = await readTextFromClipboard();
      const parsed = parseSpreadsheetText(text);
      if (parsed.length === 0) {
        toast.error(t("Clipboard does not contain spreadsheet data"));
        return;
      }
      const fitted = fitSpreadsheetRows(parsed, width);
      if (normalizeTableRows(field.value, width).length === 0) {
        applyPaste(fitted, "overwrite");
        return;
      }
      setPendingPaste(fitted);
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t("Failed to read clipboard"));
    }
  };

  const copyForSpreadsheet = async () => {
    try {
      await copyTextToClipboard(serializeSpreadsheetTsv(normalizeTableRows(field.value, width)));
      toast.success(t("Copied to clipboard"));
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t("Failed to copy"));
    }
  };

  const tableColumns = useMemo<AppTableColumnDef<TableRow>[]>(() => [
    {
      id: "row-number",
      header: "#",
      enableHiding: false,
      enableSorting: false,
      size: 48,
      meta: { label: msg("Row") },
      cell: TableRowNumberCell,
    },
    ...resolvedColumns.map((column, columnIndex) => ({
      id: column.id ?? `column-${columnIndex}`,
      header: column.label,
      size: 160,
      meta: { label: column.label, autoWidth: true as const, columnIndex },
      // flexRender treats a function cell as a component type; an inline function changes type every render and the input loses focus.
      cell: TableDataCell,
    })),
    {
      id: "actions",
      header: "",
      enableHiding: false,
      enableSorting: false,
      size: 40,
      meta: { pin: "right" as const, label: "Actions", className: "bg-card", headerClassName: "bg-muted/50" },
      cell: TableRowActionsCell,
    },
  ], [resolvedColumns]);

  const label = schema.label;
  return <TableEditorApiContext.Provider value={editorApi}>
    <FormItem>
    <FormFieldHeader
      label={label}
      required={schema.required}
      description={schema.description}
      trailing={
        <div className="flex items-center gap-1.5">
          <EditorExpandButton
            label={label}
            disabled={disabled || !resolvedColumns.length}
            onClick={() => setExpanded(true)}
          />
          <DropdownMenu>
          <LabelIconTooltip label={t("Table actions")}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={disabled || !resolvedColumns.length}
                aria-label={t("Table actions")}
              >
                <Plus />
              </Button>
            </DropdownMenuTrigger>
          </LabelIconTooltip>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem
              disabled={disabled || !resolvedColumns.length}
              onSelect={() => field.onChange([...cellRows.map((cells) => [...cells]), resolvedColumns.map(() => "")])}
            >
              {t("Add row")}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={disabled || !resolvedColumns.length}
              onSelect={() => {
                void pasteFromSpreadsheet();
              }}
            >
              {t("Paste from spreadsheet…")}</DropdownMenuItem>
            <DropdownMenuItem
              disabled={!resolvedColumns.length}
              onSelect={() => {
                void copyForSpreadsheet();
              }}
            >
              {t("Copy for spreadsheet")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        </div>
      }
    />
    <FormFieldBody>
      <FormControl>
        <EditorExpandHost
          open={expanded}
          onOpenChange={setExpanded}
          label={label}
          description={schema.description}
          sheet={
            <div className="min-h-0 flex-1 overflow-auto">
              <AppTable
                data={rows}
                columns={tableColumns}
                getRowId={(row) => row.id}
                emptyMessage={resolvedColumns.length ? t("No rows yet.") : t("Configure table columns first.")}
                enableColumnPinning
                pinColumnsOnNarrow
              />
            </div>
          }
        >
          <AppTable
            data={rows}
            columns={tableColumns}
            getRowId={(row) => row.id}
            emptyMessage={resolvedColumns.length ? t("No rows yet.") : t("Configure table columns first.")}
            enableColumnPinning
            pinColumnsOnNarrow
          />
        </EditorExpandHost>
      </FormControl>
      <FormMessage />
    </FormFieldBody>

    <AlertDialog
      open={pendingPaste !== null}
      onOpenChange={(open) => {
        if (!open) setPendingPaste(null);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Paste spreadsheet data?")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("The table already has {count} row(s). Choose whether to replace existing rows or append the pasted data.", { count: cellRows.length })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="sm:justify-end">
          <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!pendingPaste) return;
              applyPaste(pendingPaste, "append");
              setPendingPaste(null);
            }}
          >
            {t("Append")}</Button>
          <AlertDialogAction
            className={cn(buttonVariants({ variant: "default" }))}
            onClick={() => {
              if (!pendingPaste) return;
              applyPaste(pendingPaste, "overwrite");
              setPendingPaste(null);
            }}
          >
            {t("Overwrite")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </FormItem>
  </TableEditorApiContext.Provider>;
}

function TableRowNumberCell({ row }: CellContext<TableRow, unknown>) {
  return (
    <span className="block w-full text-center font-mono text-xs text-muted-foreground tabular-nums">
      {row.index + 1}
    </span>
  );
}

function TableDataCell({ row, column }: CellContext<TableRow, unknown>) {
  const uiText = useUiText();
  const { disabled, writeCell } = useTableEditorApi();
  const columnIndex = column.columnDef.meta?.columnIndex ?? 0;
  const label = column.columnDef.meta?.label ?? "";
  return (
    <Input
      disabled={disabled}
      value={row.original.cells[columnIndex] ?? ""}
      aria-label={t("{label} row {count}", { label: uiText(label), count: row.index + 1 })}
      onChange={(event) => {
        writeCell(row.index, columnIndex, event.target.value);
      }}
    />
  );
}

function TableRowActionsCell({ row }: CellContext<TableRow, unknown>) {
  const { disabled, readRows, writeRows } = useTableEditorApi();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" disabled={disabled} aria-label={t("Row {row} actions", { row: row.index + 1 })}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
        <DropdownMenuItem
          disabled={disabled}
          onClick={() => {
            const current = readRows();
            const source = current[row.index];
            if (!source) return;
            const next = current.map((cells) => [...cells]);
            next.splice(row.index + 1, 0, [...source]);
            writeRows(next);
          }}
        >
          {t("Copy")}</DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled}
          className="text-destructive focus:text-destructive"
          onClick={() => writeRows(readRows().filter((_, index) => index !== row.index))}
        >
          {t("Delete")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
