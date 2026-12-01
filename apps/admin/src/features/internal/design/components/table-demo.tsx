import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";
import { useCallback, useMemo, useState } from "react";
import type {
  RowSelectionState,
  SortingState,
} from "@tanstack/react-table";

import {
  AppTable,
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

type DemoStatus = "draft" | "published" | "archived";

type DemoRow = {
  id: string;
  name: string;
  owner: string;
  status: DemoStatus;
  views: number;
  notes: string;
};

type TreeRow = {
  id: string;
  name: string;
  kind: "folder" | "item";
  hasChildren?: boolean;
  children?: TreeRow[];
};

const basicSeed: DemoRow[] = [
  {
    id: "r1",
    name: "Launch checklist",
    owner: "Ava",
    status: "published",
    views: 1280,
    notes: "Primary release gate for the marketing site.",
  },
  {
    id: "r2",
    name: "Docs refresh",
    owner: "Noah",
    status: "draft",
    views: 420,
    notes: "Rewrite the onboarding guides before Q3.",
  },
  {
    id: "r3",
    name: "Asset cleanup",
    owner: "Mia",
    status: "archived",
    views: 96,
    notes: "Legacy campaign assets moved to cold storage.",
  },
  {
    id: "r4",
    name: "Search tuning",
    owner: "Liam",
    status: "published",
    views: 860,
    notes: "Synonym map updates for product catalog queries.",
  },
  {
    id: "r5",
    name: "Homepage A/B",
    owner: "Emma",
    status: "draft",
    views: 310,
    notes: "Hero copy experiment tracking conversion lift.",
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

type TableStateMode = "ready" | "loading" | "error" | "empty";

function statusBadge(status: DemoStatus) {
  const variant =
    status === "published"
      ? "default"
      : status === "draft"
        ? "secondary"
        : "outline";

  return <Badge variant={variant}>{status}</Badge>;
}

function createDemoColumns(options?: {
  pinName?: boolean;
}): AppTableColumnDef<DemoRow>[] {
  return [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Name")} />
      ),
      enableSorting: true,
      size: 220,
      meta: {
        label: "Name",
        ...(options?.pinName ? { pin: "left" as const } : {}),
      },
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
      cell: ({ row }) => statusBadge(row.original.status),
    },
    {
      accessorKey: "views",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Views")} />
      ),
      enableSorting: true,
      meta: { label: "Views" },
      cell: ({ row }) => (
        <span className="font-mono text-sm">
          {formatCompactCount(row.original.views)}
        </span>
      ),
    },
  ];
}

function StatePreview({ values }: { values: unknown }) {
  return (
    <pre className="overflow-auto rounded-md bg-muted p-3 text-xs leading-relaxed">
      {JSON.stringify(values, null, 2)}
    </pre>
  );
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

export function TableDemo() {
  const basicColumns = useMemo(() => createDemoColumns({ pinName: true }), []);
  const selectionColumns = useMemo(() => createDemoColumns(), []);
  const expandableColumns = useMemo(() => createDemoColumns(), []);

  const [sorting, setSorting] = useState<SortingState>([]);
  const [basicData] = useState(() => structuredClone(basicSeed));

  const [selectionData, setSelectionData] = useState(() =>
    structuredClone(basicSeed),
  );
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const [expandableData] = useState(() => structuredClone(basicSeed));

  const [treeData, setTreeData] = useState(() => structuredClone(treeSeed));

  const [stateMode, setStateMode] = useState<TableStateMode>("ready");
  const [stateData] = useState(() => structuredClone(basicSeed.slice(0, 3)));

  const treeColumns = useMemo<AppTableColumnDef<TreeRow>[]>(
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

  const selectedIds = Object.keys(rowSelection).filter(
    (id) => rowSelection[id],
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("Basic sorting and pinning")}</CardTitle>
          <CardDescription>
            {t("Sortable headers via")}{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">
              {t("AppTableColumnHeader")}</code>
            {t(", with the Name column pinned left (")}<code className="rounded bg-muted px-1 py-0.5 text-xs">
              meta.pin
            </code>
            ).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <AppTable<DemoRow>
            data={basicData}
            columns={basicColumns}
            getRowId={(row) => row.id}
            enableRowSelection={false}
            sorting={sorting}
            onSortingChange={setSorting}
            pinColumnsOnNarrow
          />
          <StatePreview values={{ sorting }} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Selection and row reorder")}</CardTitle>
          <CardDescription>
            {t("Checkbox selection plus drag handles. Sorting disables reorder until cleared.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <AppTable<DemoRow>
            data={selectionData}
            columns={selectionColumns}
            getRowId={(row) => row.id}
            enableRowSelection
            enableRowReorder
            rowSelection={rowSelection}
            onRowSelectionChange={setRowSelection}
            onDataReorder={(next) => setSelectionData(next)}
          />
          <StatePreview
            values={{
              selectedIds,
              order: selectionData.map((row) => row.id),
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Expandable detail rows")}</CardTitle>
          <CardDescription>
            {t("Inline detail pane rendered by")}{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">
              expandable.renderExpandedContent</code>
            .
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AppTable<DemoRow>
            data={expandableData}
            columns={expandableColumns}
            getRowId={(row) => row.id}
            enableRowSelection={false}
            expandable={{
              renderExpandedContent: (row) => (
                <div className="space-y-1 text-sm">
                  <div className="font-medium text-foreground">{row.name}</div>
                  <p className="text-muted-foreground">{row.notes}</p>
                </div>
              ),
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Tree with lazy children")}</CardTitle>
          <CardDescription>
            {t("Folders that already have children expand immediately. Content and Settings load children on first expand with a short delay.")}</CardDescription>
        </CardHeader>
        <CardContent>
          <AppTable<TreeRow>
            data={treeData}
            columns={treeColumns}
            getRowId={(row) => row.id}
            enableRowSelection={false}
            tree={{
              getSubRows: (row) => row.children,
              getRowCanExpand: (row) =>
                row.kind === "folder" &&
                (Boolean(row.children?.length) || Boolean(row.hasChildren)),
              shouldLoadChildren: (row) =>
                Boolean(row.hasChildren) && !row.children?.length,
              onLoadChildren: handleLoadChildren,
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Loading, error, and empty states")}</CardTitle>
          <CardDescription>
            {t("Toggle the table surface states used by list pages.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["ready", "Ready"],
                ["loading", "Loading"],
                ["error", "Error"],
                ["empty", "Empty"],
              ] as const
            ).map(([mode, label]) => (
              <Button
                key={mode}
                type="button"
                size="sm"
                variant={stateMode === mode ? "default" : "outline"}
                onClick={() => setStateMode(mode)}
              >
                {label}
              </Button>
            ))}
          </div>
          <AppTable<DemoRow>
            data={stateMode === "empty" ? [] : stateData}
            columns={basicColumns}
            getRowId={(row) => row.id}
            enableRowSelection={false}
            isLoading={stateMode === "loading"}
            isError={stateMode === "error"}
            emptyMessage={t("No demo rows for this state.")}
            errorMessage="Simulated load failure for the demo."
          />
        </CardContent>
      </Card>
    </div>
  );
}
