import { t } from "@admin/common/i18n";
import { useCallback, useMemo, useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import type {
  ColumnOrderState,
  RowSelectionState,
  SortingState,
  VisibilityState,
} from "@tanstack/react-table";
import {
  Archive,
  Bookmark,
  Download,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type {
  AppFormAction,
  FormControlComponentProps,
  FormFieldSchema,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import {
  AppTableColumnHeader,
  type AppTableColumnDef,
} from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
} from "@admin/common/ui/form";

type DemoStatus = "all" | "draft" | "published" | "archived";
type SurfaceMode = "ready" | "loading" | "error" | "empty";

type DemoItem = {
  id: string;
  title: string;
  owner: string;
  status: Exclude<DemoStatus, "all">;
  updatedAt: string;
  tags: string[];
};

type TreeRow = {
  id: string;
  name: string;
  kind: "folder" | "item";
  hasChildren?: boolean;
  children?: TreeRow[];
};

const querySchema = z.object({
  keyword: z.string(),
  status: z.enum(["all", "draft", "published", "archived"]),
  mine: z.boolean(),
});

type QueryValues = z.infer<typeof querySchema>;

const defaultFilters: QueryValues = {
  keyword: "",
  status: "all",
  mine: false,
};

const pageSizeOptions = [5, 10, 20];
const surfaceModes = [
  ["ready", "Ready"],
  ["loading", "Loading"],
  ["error", "Error"],
  ["empty", "Empty"],
] as const;

const demoCatalog: DemoItem[] = [
  {
    id: "d1",
    title: "Homepage hero",
    owner: "Ava",
    status: "published",
    updatedAt: "2026-03-01",
    tags: ["marketing", "web"],
  },
  {
    id: "d2",
    title: "Docs sidebar",
    owner: "Noah",
    status: "draft",
    updatedAt: "2026-03-04",
    tags: ["docs"],
  },
  {
    id: "d3",
    title: "Pricing table",
    owner: "Mia",
    status: "published",
    updatedAt: "2026-02-18",
    tags: ["marketing"],
  },
  {
    id: "d4",
    title: "Changelog digest",
    owner: "Liam",
    status: "archived",
    updatedAt: "2026-01-22",
    tags: ["product"],
  },
  {
    id: "d5",
    title: "Onboarding checklist",
    owner: "Emma",
    status: "draft",
    updatedAt: "2026-03-06",
    tags: ["product", "docs"],
  },
  {
    id: "d6",
    title: "Support macros",
    owner: "Olivia",
    status: "published",
    updatedAt: "2026-02-28",
    tags: ["support"],
  },
  {
    id: "d7",
    title: "Release notes template",
    owner: "James",
    status: "draft",
    updatedAt: "2026-03-05",
    tags: ["product"],
  },
  {
    id: "d8",
    title: "Partner banner",
    owner: "Sophia",
    status: "archived",
    updatedAt: "2025-12-11",
    tags: ["marketing"],
  },
  {
    id: "d9",
    title: "API reference intro",
    owner: "Noah",
    status: "published",
    updatedAt: "2026-02-10",
    tags: ["docs", "api"],
  },
  {
    id: "d10",
    title: "Status page copy",
    owner: "Ava",
    status: "draft",
    updatedAt: "2026-03-07",
    tags: ["ops"],
  },
  {
    id: "d11",
    title: "Email footer",
    owner: "Mia",
    status: "published",
    updatedAt: "2026-01-30",
    tags: ["marketing"],
  },
  {
    id: "d12",
    title: "Legacy FAQ",
    owner: "Liam",
    status: "archived",
    updatedAt: "2025-11-02",
    tags: ["support"],
  },
];

const treeSeed: TreeRow[] = [
  {
    id: "folder-content",
    name: "Content",
    kind: "folder",
    hasChildren: true,
  },
  {
    id: "folder-media",
    name: "Media",
    kind: "folder",
    children: [
      { id: "media-images", name: "Images", kind: "item" },
      { id: "media-videos", name: "Videos", kind: "item" },
    ],
  },
  {
    id: "folder-settings",
    name: "Settings",
    kind: "folder",
    hasChildren: true,
  },
];

const lazyChildrenById: Record<string, TreeRow[]> = {
  "folder-content": [
    { id: "content-articles", name: "Articles", kind: "item" },
    { id: "content-pages", name: "Pages", kind: "item" },
  ],
  "folder-settings": [
    { id: "settings-general", name: "General", kind: "item" },
    { id: "settings-access", name: "Access", kind: "item" },
  ],
};

function OwnerLockControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundField = fieldSchema as FormValueFieldSchema<TValues>;

  return (
    <FormField
      control={control}
      name={boundField.name}
      render={({ field }) => {
        const locked = field.value === true;
        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <FormControl>
                <Button
                  type="button"
                  size="sm"
                  variant={locked ? "default" : "outline"}
                  disabled={disabled}
                  onClick={() => field.onChange(!locked)}
                >
                  {locked ? t("Only Ava") : t("Any owner")}
                </Button>
              </FormControl>
            </FormFieldBody>
          </FormItem>
        );
      }}
    />
  );
}

function itemMatches(item: DemoItem, filters: QueryValues) {
  if (filters.mine && item.owner !== "Ava") {
    return false;
  }

  if (filters.status !== "all" && item.status !== filters.status) {
    return false;
  }

  const keyword = filters.keyword.trim().toLowerCase();
  if (!keyword) {
    return true;
  }

  return (
    item.title.toLowerCase().includes(keyword) ||
    item.owner.toLowerCase().includes(keyword) ||
    item.tags.some((tag) => tag.toLowerCase().includes(keyword))
  );
}

function filterItems(items: DemoItem[], filters: QueryValues) {
  return items.filter((item) => itemMatches(item, filters));
}

function sortItems(items: DemoItem[], sorting: SortingState) {
  if (sorting.length === 0) {
    return items;
  }

  const [{ id, desc }] = sorting;
  const direction = desc ? -1 : 1;
  return [...items].sort((left, right) => {
    const leftValue = String(left[id as keyof DemoItem] ?? "");
    const rightValue = String(right[id as keyof DemoItem] ?? "");
    return leftValue.localeCompare(rightValue) * direction;
  });
}

function reorderFilteredWindow(
  items: DemoItem[],
  filters: QueryValues,
  page: number,
  pageSize: number,
  nextPage: DemoItem[],
) {
  const filtered = filterItems(items, filters);
  const start = (page - 1) * pageSize;
  const reordered = [
    ...filtered.slice(0, start),
    ...nextPage,
    ...filtered.slice(start + nextPage.length),
  ];
  let cursor = 0;

  return items.map((item) => {
    if (!itemMatches(item, filters)) {
      return item;
    }

    const next = reordered[cursor];
    cursor += 1;
    return next ?? item;
  });
}

function selectedIds(selection: RowSelectionState) {
  return Object.entries(selection)
    .filter(([, selected]) => selected)
    .map(([id]) => id);
}

function createColumns(
  onOpen: (item: DemoItem) => void,
): AppTableColumnDef<DemoItem>[] {
  return [
    {
      accessorKey: "title",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Title")} />
      ),
      enableSorting: true,
      size: 240,
      meta: { label: "Title", pin: "left" },
      cell: ({ row }) => (
        <div className="space-y-1">
          <div className="font-medium">{row.original.title}</div>
          <div className="flex flex-wrap gap-1">
            {row.original.tags.map((tag) => (
              <Badge key={tag} variant="outline">
                {tag}
              </Badge>
            ))}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "owner",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Owner")} />
      ),
      enableSorting: true,
      meta: { label: "Owner" },
    },
    {
      accessorKey: "status",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Status")} />
      ),
      enableSorting: true,
      meta: { label: "Status" },
      cell: ({ row }) => {
        const status = row.original.status;
        const variant =
          status === "published"
            ? "default"
            : status === "draft"
              ? "secondary"
              : "outline";

        return <Badge variant={variant}>{status}</Badge>;
      },
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Updated")} />
      ),
      enableSorting: true,
      meta: { label: "Updated" },
      cell: ({ row }) => (
        <span className="font-mono text-sm">{row.original.updatedAt}</span>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      enableHiding: false,
      size: 96,
      meta: { label: "Actions", pin: "right" },
      cell: ({ row }) => (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={(event) => {
            event.stopPropagation();
            onOpen(row.original);
          }}
        >
          {t("Open")}</Button>
      ),
    },
  ];
}

function patchTreeChildren(
  nodes: TreeRow[],
  parentId: string,
  children: TreeRow[],
): TreeRow[] {
  return nodes.map((node) => {
    if (node.id === parentId) {
      return { ...node, children, hasChildren: children.length > 0 };
    }

    if (!node.children?.length) {
      return node;
    }

    return {
      ...node,
      children: patchTreeChildren(node.children, parentId, children),
    };
  });
}

function SingleSelectDemo({
  columns,
}: {
  columns: AppTableColumnDef<DemoItem>[];
}) {
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const rows = demoCatalog.slice(0, 5);
  const selectedId = selectedIds(rowSelection)[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Single selection")}</CardTitle>
        <CardDescription>
          {t("One row at a time. Click the row to select it. Archived rows stay disabled.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <AppDataView<Record<string, never>, DemoItem>
          toolbar={{
            left: (
              <span className="text-sm text-muted-foreground">
                {selectedId ? t("Selected {selectedId}", { selectedId: selectedId }) : t("Nothing selected")}
              </span>
            ),
          }}
          table={{
            data: rows,
            columns,
            getRowId: (item) => item.id,
            emptyMessage: "No rows in the single-select sample.",
            enableRowSelection: (item) => item.status !== "archived",
            enableMultiRowSelection: false,
            selectRowOnClick: true,
            rowSelection,
            onRowSelectionChange: setRowSelection,
          }}
        />
      </CardContent>
    </Card>
  );
}

function TreeRowsDemo() {
  const [treeData, setTreeData] = useState(() => structuredClone(treeSeed));
  const columns = useMemo<AppTableColumnDef<TreeRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Name")} />
        ),
        meta: { label: "Name" },
        cell: ({ row }) => (
          <span className="font-medium">{row.original.name}</span>
        ),
      },
      {
        accessorKey: "kind",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Kind")} />
        ),
        meta: { label: "Kind" },
        cell: ({ row }) => (
          <Badge variant="outline">{row.original.kind}</Badge>
        ),
      },
    ],
    [],
  );
  const handleLoadChildren = useCallback(async (row: TreeRow) => {
    await new Promise((resolve) => {
      window.setTimeout(resolve, 450);
    });
    const children = lazyChildrenById[row.id] ?? [];
    setTreeData((current) => patchTreeChildren(current, row.id, children));
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Tree rows")}</CardTitle>
        <CardDescription>
          {t("Media expands immediately. Content and Settings load children on first expand.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <AppDataView<Record<string, never>, TreeRow>
          table={{
            data: treeData,
            columns,
            getRowId: (row) => row.id,
            emptyMessage: "No tree rows.",
            enableRowSelection: false,
            tree: {
              getSubRows: (row) => row.children,
              getRowCanExpand: (row) =>
                row.kind === "folder" &&
                (Boolean(row.children?.length) || Boolean(row.hasChildren)),
              shouldLoadChildren: (row) =>
                Boolean(row.hasChildren) && !row.children?.length,
              onLoadChildren: handleLoadChildren,
            },
          }}
        />
      </CardContent>
    </Card>
  );
}

export function DataDemo() {
  const [items, setItems] = useState(() => structuredClone(demoCatalog));
  const [filters, setFilters] = useState<QueryValues>(defaultFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [sorting, setSorting] = useState<SortingState>([]);
  const [surfaceMode, setSurfaceMode] = useState<SurfaceMode>("ready");

  const [cursorPage, setCursorPage] = useState(1);
  const [cursorPageSize, setCursorPageSize] = useState(5);
  const [cursorSelection, setCursorSelection] = useState<RowSelectionState>({});
  const [cursorDisabled, setCursorDisabled] = useState(false);

  const columns = useMemo(
    () =>
      createColumns((item) => {
        toast.message(item.title, {
          description: `${item.owner} · ${item.status}`,
        });
      }),
    [],
  );
  const queryFields = useMemo<FormFieldSchema<QueryValues>[]>(
    () => [
      {
        name: "keyword",
        label: "Keywords",
        type: "input",
        placeholder: "Search title, owner, or tag",
      },
      {
        name: "status",
        label: "Status",
        type: "select",
        options: [
          { label: "All statuses", value: "all" },
          { label: "Draft", value: "draft" },
          { label: "Published", value: "published" },
          { label: "Archived", value: "archived" },
        ],
      },
      {
        name: "mine",
        label: "Owner scope",
        description: "Custom control registered on the filter form.",
        type: "owner-lock",
      },
    ],
    [],
  );
  const filterActions = useMemo<AppFormAction<QueryValues>[]>(
    () => [
      {
        key: "reset",
        label: "Clear filters",
        type: "reset",
        variant: "outline",
        size: "sm",
        icon: <RotateCcw className="size-4" />,
      },
      {
        key: "save-view",
        label: "Save view",
        type: "button",
        variant: "secondary",
        size: "sm",
        icon: <Bookmark className="size-4" />,
        onClick: ({ values }) => {
          toast.message(t("View saved"), {
            description: JSON.stringify(values),
          });
        },
      },
      {
        key: "submit",
        label: "Apply filters",
        type: "submit",
        size: "sm",
        icon: <Search className="size-4" />,
      },
    ],
    [],
  );

  const filteredItems = useMemo(
    () => sortItems(filterItems(items, filters), sorting),
    [filters, items, sorting],
  );
  const total = filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageRows = filteredItems.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );
  const tableRows = surfaceMode === "empty" ? [] : pageRows;

  const cursorTotalPages = Math.max(
    1,
    Math.ceil(filteredItems.length / cursorPageSize),
  );
  const safeCursorPage = Math.min(cursorPage, cursorTotalPages);
  const cursorRows = filteredItems.slice(
    (safeCursorPage - 1) * cursorPageSize,
    safeCursorPage * cursorPageSize,
  );
  const hasNextCursor = safeCursorPage < cursorTotalPages;

  const selectedCount = selectedIds(rowSelection).length;
  const cursorSelectedCount = selectedIds(cursorSelection).length;
  const activeFilterCount = [
    filters.keyword.trim(),
    filters.status !== "all" ? filters.status : "",
    filters.mine ? "mine" : "",
  ].filter(Boolean).length;

  function applyFilters(next: QueryValues) {
    setFilters(next);
    setPage(1);
    setCursorPage(1);
    setRowSelection({});
    setCursorSelection({});
  }

  return (
    <div className="flex flex-col gap-6">
      <AppDataView<QueryValues, DemoItem>
        agentLabel="Numbered pagination"
        className="w-full min-w-0"
        initialFilterVisible
        filterSummary={
          activeFilterCount === 0 ? (
            <span className="text-sm text-muted-foreground">
              {t("No active filters")}</span>
          ) : (
            <>
              {filters.keyword.trim() ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => applyFilters({ ...filters, keyword: "" })}
                >
                  {t("Keyword:")}{filters.keyword.trim()}
                </Button>
              ) : null}
              {filters.status !== "all" ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => applyFilters({ ...filters, status: "all" })}
                >
                  {t("Status:")}{filters.status}
                </Button>
              ) : null}
              {filters.mine ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => applyFilters({ ...filters, mine: false })}
                >
                  {t("Owner: Ava")}</Button>
              ) : null}
            </>
          )
        }
        filterForm={{
          urlQuery: false,
          schema: querySchema,
          defaultValues: filters,
          fields: queryFields,
          controls: { "owner-lock": OwnerLockControl },
          layout: { columns: { base: 1, md: 2, xl: 4 }, maxWidth: "full" },
          actions: filterActions,
          submitLabel: "Apply filters",
          resetLabel: "Clear filters",
          onSubmit: async (values) => {
            applyFilters(values);
          },
          onReset: () => {
            applyFilters(defaultFilters);
          },
        }}
        toolbar={{
          showFilterToggle: true,
          filterToggleLabel: "Query",
          filterCount: activeFilterCount,
          left: (
            <div className="flex flex-wrap items-center gap-2">
              {surfaceModes.map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={surfaceMode === mode ? "default" : "outline"}
                  onClick={() => setSurfaceMode(mode)}
                >
                  {label}
                </Button>
              ))}
            </div>
          ),
          leftActions: [
            {
              key: "create",
              label: "New item",
              icon: <Plus className="size-4" />,
              onClick: () => {
                toast.message(t("Demo action"), {
                  description: "Create is mocked in this catalog.",
                });
              },
            },
          ],
          rightActions: [
            {
              key: "export",
              label: "Export",
              icon: <Download className="size-4" />,
              onClick: () => {
                toast.message(t("Export queued"), {
                  description: t("{total} visible rows", { total: total }),
                });
              },
            },
          ],
          selection: {
            count: selectedCount,
            label: "Bulk",
            clearLabel: "Deselect",
            actions: [
              {
                key: "archive-selected",
                label: "Archive selected",
                icon: <Archive className="size-4" />,
                disabled: selectedCount === 0,
                onClick: () => {
                  const ids = new Set(selectedIds(rowSelection));
                  setItems((current) =>
                    current.map((item) =>
                      ids.has(item.id) ? { ...item, status: "archived" } : item,
                    ),
                  );
                  setRowSelection({});
                  toast.success(t("Archived {size} demo item(s)", { size: ids.size }));
                },
              },
              {
                key: "delete-selected",
                label: "Delete selected",
                icon: <Trash2 className="size-4" />,
                variant: "destructive",
                disabled: selectedCount === 0,
                onClick: () => {
                  const ids = new Set(selectedIds(rowSelection));
                  setItems((current) =>
                    current.filter((item) => !ids.has(item.id)),
                  );
                  setRowSelection({});
                  toast.success(t("Removed {size} demo item(s)", { size: ids.size }));
                },
              },
            ],
            onClear: () => setRowSelection({}),
          },
          right: (
            <AppDataViewOptions<DemoItem>
              columns={columns}
              columnVisibility={columnVisibility}
              columnOrder={columnOrder}
              onColumnVisibilityChange={setColumnVisibility}
              onColumnOrderChange={setColumnOrder}
            />
          ),
        }}
        table={{
          data: tableRows,
          columns,
          getRowId: (item) => item.id,
          emptyMessage: "No demo items match the current filters.",
          errorMessage: "Simulated load failure for the demo.",
          isLoading: surfaceMode === "loading",
          isError: surfaceMode === "error",
          loadingRowCount: 4,
          enableRowSelection: (item) => item.status !== "archived",
          selectRowOnClick: true,
          enableRowReorder: true,
          disableRowReorder: surfaceMode !== "ready",
          onDataReorder: (nextPage) => {
            setItems((current) =>
              reorderFilteredWindow(
                current,
                filters,
                currentPage,
                pageSize,
                nextPage,
              ),
            );
          },
          rowSelection,
          onRowSelectionChange: setRowSelection,
          sorting,
          onSortingChange: (next) => {
            setSorting(next);
            setPage(1);
          },
          manualSorting: true,
          columnVisibility,
          onColumnVisibilityChange: setColumnVisibility,
          columnOrder,
          onColumnOrderChange: setColumnOrder,
          pinColumnsOnNarrow: true,
          expandable: {
            renderExpandedContent: (item) => (
              <div className="space-y-1 text-sm">
                <div className="font-medium text-foreground">{item.title}</div>
                <p className="text-muted-foreground">
                  {item.id} · {item.tags.join(", ") || t("No tags")}
                </p>
              </div>
            ),
          },
        }}
        pagination={{
          total: surfaceMode === "empty" ? 0 : total,
          selectedCount,
          page: currentPage,
          totalPages: surfaceMode === "empty" ? 1 : totalPages,
          pageSize,
          pageSizeOptions,
          onPageChange: setPage,
          onPageSizeChange: (value) => {
            setPageSize(value);
            setPage(1);
          },
        }}
      />

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("Cursor pagination")}</h2>
          <p className="text-sm text-muted-foreground">
            {t("Same filtered rows, with selection, bulk actions, and a disabled pager.")}</p>
        </div>
        <AppDataView<Record<string, never>, DemoItem>
          agentLabel="Cursor pagination"
          toolbar={{
            leftActions: [
              {
                key: "toggle-cursor",
                label: cursorDisabled ? "Resume paging" : "Pause paging",
                onClick: () => setCursorDisabled((current) => !current),
              },
            ],
            selection: {
              count: cursorSelectedCount,
              label: "Bulk",
              clearLabel: "Deselect",
              actions: [
                {
                  key: "review-selected",
                  label: "Mark reviewed",
                  disabled: cursorSelectedCount === 0,
                  onClick: () => {
                    toast.success(
                      t("Reviewed {value}", { value: selectedIds(cursorSelection).join(", ") }),
                    );
                    setCursorSelection({});
                  },
                },
              ],
              onClear: () => setCursorSelection({}),
            },
          }}
          table={{
            data: cursorRows,
            columns,
            getRowId: (item) => item.id,
            emptyMessage: "No demo items on this cursor page.",
            enableRowSelection: (item) => item.status !== "archived",
            selectRowOnClick: true,
            rowSelection: cursorSelection,
            onRowSelectionChange: setCursorSelection,
            columnVisibility,
            columnOrder,
          }}
          cursorPagination={{
            total: filteredItems.length,
            page: safeCursorPage,
            pageSize: cursorPageSize,
            pageSizeOptions,
            hasNext: hasNextCursor,
            disabled: cursorDisabled,
            onPrevious: () =>
              setCursorPage((current) => Math.max(1, current - 1)),
            onNext: () =>
              setCursorPage((current) =>
                hasNextCursor ? current + 1 : current,
              ),
            onPageSizeChange: (value) => {
              setCursorPageSize(value);
              setCursorPage(1);
            },
          }}
        />
      </section>

      <SingleSelectDemo columns={columns} />
      <TreeRowsDemo />
    </div>
  );
}
