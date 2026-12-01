import { t, msg } from "@admin/common/i18n";
import { FolderVisual } from "@admin/common/form/upload";
import { AppDataView } from "@admin/common/data";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";
import { cn } from "@admin/common/utils/style";
import { cutItemRowClassName } from "@admin/common/ui/cut-item-row";
import { CutItemVeil } from "@admin/common/ui/cut-item-veil";
import { Check, CircleAlert, Inbox } from "lucide-react";
import type { RowSelectionState } from "@tanstack/react-table";
import { cmsAssetBrowserUrl } from "../lib/browser-url";
import { CmsAssetCardVisual } from "./asset-card-visual";
import { cmsBrowserAssetKindLabel } from "../lib/asset-kind";
import { resolveCmsBrowseAssetPreviewMime } from "../lib/preview-mime";
import type { CmsAssetSource, CmsAssetBrowser, CmsAssetResource } from "../lib/asset";

export type AssetBrowserDirectory = CmsAssetBrowser["directories"][number];
type BrowserItem =
  | { kind: "source"; id: string; source: CmsAssetSource }
  | { kind: "directory"; id: string; directory: AssetBrowserDirectory }
  | { kind: "resource"; id: string; resource: CmsAssetResource };
type Props = {
  viewMode?: "grid" | "table";
  sources?: readonly CmsAssetSource[];
  directories?: readonly AssetBrowserDirectory[];
  resources?: readonly CmsAssetResource[];
  selectedResourceId?: string;
  selectedItemIds?: ReadonlySet<string>;
  cutItemIds?: ReadonlySet<string>;
  onToggleItem?: (id: string) => void;
  onSelectedItemIdsChange?: (ids: Set<string>) => void;
  selectableKinds?: readonly ("source" | "directory" | "resource")[];
  /** Card click selects a directory. Corner keeps card click as open and selects from the corner control. */
  directorySelection?: "card" | "corner";
  /** Resource that Confirm will submit when several resources stay selected for batch actions. */
  confirmItemId?: string;
  /** Selected resources that stay in the batch but are not part of Confirm. */
  batchOnlyItemIds?: ReadonlySet<string>;
  resourceSelectable?: (resource: CmsAssetResource) => boolean;
  loading?: boolean;
  error?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  emptyMessage?: string;
  emptyAction?: React.ReactNode;
  onOpenSource?: (source: CmsAssetSource) => void;
  onOpenDirectory?: (directory: AssetBrowserDirectory) => void;
  onSelectResource?: (resource: CmsAssetResource) => void;
  renderSourceActions?: (source: CmsAssetSource) => React.ReactNode;
  renderDirectoryActions?: (
    directory: AssetBrowserDirectory,
  ) => React.ReactNode;
  renderResourceActions?: (resource: CmsAssetResource) => React.ReactNode;
  /** Card-mode only: centered preview CTA for abnormal Storage-backed resources. */
  renderResourcePreviewAction?: (
    resource: CmsAssetResource,
  ) => React.ReactNode;
};

export function AssetBrowserGrid({
  viewMode = "grid",
  sources = [],
  directories = [],
  resources = [],
  selectedResourceId,
  selectedItemIds,
  cutItemIds,
  onToggleItem,
  onSelectedItemIdsChange,
  selectableKinds,
  directorySelection = "card",
  confirmItemId,
  batchOnlyItemIds,
  resourceSelectable,
  loading,
  error,
  errorMessage,
  onRetry,
  emptyMessage = msg("No assets found."),
  emptyAction,
  onOpenSource,
  onOpenDirectory,
  onSelectResource,
  renderSourceActions,
  renderDirectoryActions,
  renderResourceActions,
  renderResourcePreviewAction,
}: Props) {
  const items: BrowserItem[] = [
    ...sources.map((source) => ({
      kind: "source" as const,
      id: source.id,
      source,
    })),
    ...directories.map((directory) => ({
      kind: "directory" as const,
      id: "id" in directory ? directory.id : directory.path,
      directory,
    })),
    ...resources.map((resource) => ({
      kind: "resource" as const,
      id: resource.extensionId ?? `${resource.sourceId}:${resource.resourceId}`,
      resource,
    })),
  ];
  const input = {
    onOpenSource,
    onOpenDirectory,
    onSelectResource,
    renderSourceActions,
    renderDirectoryActions,
    renderResourceActions,
    renderResourcePreviewAction,
  };
  const cornerDirectories = directorySelection === "corner";
  const selectable = (item: BrowserItem) =>
    !selectableKinds || selectableKinds.includes(item.kind);
  const isSelectable = (item: BrowserItem) =>
    (selectable(item) || (cornerDirectories && item.kind === "directory")) &&
    !hasBlockingPreviewAction(item, renderResourcePreviewAction) &&
    (item.kind !== "resource" || resourceSelectable?.(item.resource) !== false);
  if (error) {
    return (
      <State
        error
        title={t("Failed to load assets")}
        description={t(errorMessage ?? "Try again later")}
        onRetry={onRetry}
      />
    );
  }
  if (viewMode === "table")
    return (
      <AppDataView
        table={{
          data: items,
          columns: createColumns({ ...input, confirmItemId, batchOnlyItemIds, resourceSelectable }),
          getRowId: (item) => item.id,
          enableRowSelection: onSelectedItemIdsChange
            ? (item) => isSelectable(item)
            : false,
          rowSelection: Object.fromEntries(
            [...(selectedItemIds ?? [])]
              .filter((id) => {
                const item = items.find((candidate) => candidate.id === id);
                return item ? isSelectable(item) : false;
              })
              .map((id) => [id, true]),
          ),
          rowClassName: (item) =>
            cutItemIds?.has(item.id) ? cutItemRowClassName : undefined,
          onRowSelectionChange: (updater) => {
            const current = Object.fromEntries(
              [...(selectedItemIds ?? [])].map((id) => [id, true]),
            ) as RowSelectionState;
            const next =
              typeof updater === "function" ? updater(current) : updater;
            onSelectedItemIdsChange?.(
              new Set(
                Object.entries(next)
                  .filter(([id, selected]) => {
                    if (!selected) return false;
                    const item = items.find((candidate) => candidate.id === id);
                    return item ? isSelectable(item) : false;
                  })
                  .map(([id]) => id),
              ),
            );
          },
          isLoading: loading,
          isError: error,
          errorMessage: errorMessage ?? "Try again later",
          emptyMessage,
        }}
      />
    );
  if (loading) return <State title={t("Loading assets…")} />;
  if (!items.length)
    return (
      <State
        title={t("No data")}
        description={t(emptyMessage)}
        action={emptyAction}
      />
    );
  return (
    <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(160px,1fr))]">
      {items.map((item) => {
        const previewAction =
          item.kind === "resource"
            ? renderResourcePreviewAction?.(item.resource)
            : null;
        const blocked = Boolean(previewAction);
        const wrongKind =
          item.kind === "resource" && resourceSelectable?.(item.resource) === false;
        const canSelect = isSelectable(item);
        const opensDirectory =
          cornerDirectories && item.kind === "directory";
        const cut = cutItemIds?.has(item.id) === true;
        const selected =
          !blocked &&
          (selectedItemIds?.has(item.id) ||
            (item.kind === "resource" &&
              selectedResourceId === item.resource.resourceId));
        const batchOnly =
          selected &&
          item.kind === "resource" &&
          (batchOnlyItemIds?.has(item.id) ||
            (confirmItemId != null && item.id !== confirmItemId));
        return (
          <div
            key={item.id}
            title={
              wrongKind
                ? t("This file type cannot be selected for this field")
                : undefined
            }
            className={cn(
              "group relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card text-left transition-colors",
              wrongKind ? "cursor-default" : "cursor-pointer hover:border-primary/60",
              blocked && "cursor-default",
              selected &&
                (batchOnly
                  ? "border-2 border-muted-foreground/40"
                  : "border-2 border-primary/80"),
            )}
            onClick={() => {
              if (blocked || wrongKind) return;
              if (opensDirectory) {
                onOpenDirectory?.(item.directory);
                return;
              }
              if (canSelect) onToggleItem?.(item.id);
              else open(item, onOpenSource, onOpenDirectory);
            }}
          >
            {opensDirectory && onToggleItem ? (
              <button
                type="button"
                aria-label={t(selected ? msg("Deselect folder {name}") : msg("Select folder {name}"), { name: name(item) })}
                className="absolute left-2 top-2 z-10"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleItem(item.id);
                }}
              >
                <div
                  className={cn(
                    "flex size-5 items-center justify-center rounded-full border bg-background",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/40 text-transparent",
                  )}
                >
                  <Check className="size-3.5" strokeWidth={3} />
                </div>
              </button>
            ) : !blocked && onToggleItem && canSelect ? (
              <div className="absolute left-2 top-2 z-10">
                <div
                  className={cn(
                    "flex size-5 items-center justify-center rounded-full border transition-all",
                    selected
                      ? batchOnly
                        ? "scale-100 border-muted-foreground/40 bg-muted text-muted-foreground opacity-100"
                        : "scale-100 border-primary bg-primary text-primary-foreground opacity-100"
                      : "scale-0 border-muted-foreground/30 bg-background opacity-0",
                  )}
                >
                  <Check className="size-3.5" strokeWidth={3} />
                </div>
              </div>
            ) : null}
            <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden bg-muted/30">
              {item.kind === "resource" ? (
                <ResourceVisual
                  resource={item.resource}
                  imageClassName="p-3"
                  iconClassName="size-12 text-muted-foreground"
                  sizes="(max-width: 640px) 50vw, 160px"
                />
              ) : (
                <FolderVisual className="size-12" />
              )}
              {previewAction ? (
                <div
                  className="absolute inset-0 z-10 flex items-center justify-center bg-background/70 p-3"
                  onClick={(event) => event.stopPropagation()}
                >
                  {previewAction}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className={cn("block w-full min-w-0 text-left", wrongKind && "cursor-default")}
              aria-disabled={wrongKind || undefined}
              title={
                wrongKind
                  ? t("This file type cannot be selected for this field")
                  : name(item)
              }
              onClick={(event) => {
                event.stopPropagation();
                if (blocked || wrongKind) return;
                if (opensDirectory) {
                  onOpenDirectory?.(item.directory);
                  return;
                }
                if (onToggleItem && canSelect) {
                  onToggleItem(item.id);
                  return;
                }
                item.kind === "resource"
                  ? onSelectResource?.(item.resource)
                  : open(item, onOpenSource, onOpenDirectory);
              }}
            >
              <div className="flex w-full flex-col p-3 text-left">
                <div
                  className="line-clamp-1 w-full break-all text-sm font-medium"
                  title={
                    wrongKind
                      ? t("This file type cannot be selected for this field")
                      : name(item)
                  }
                >
                  {name(item)}
                </div>
                <div className="mt-1 flex w-full items-center justify-between text-xs text-muted-foreground">
                  <span className="truncate">{t(kindLabel(item))}</span>
                  <span>
                    {item.kind === "resource"
                      ? t(
                          resourceStatusLabel(
                            item.resource.extensionStatus ??
                              item.resource.resolution,
                          ),
                        )
                      : item.kind === "directory"
                        ? t("Folder")
                        : t("Source")}
                  </span>
                </div>
              </div>
            </button>
            {cut ? <CutItemVeil /> : null}
            {!blocked ? (
              <div
                className="absolute right-2 top-2 z-10 flex items-center gap-1"
                onClick={(event) => event.stopPropagation()}
              >
                {actions(
                  item,
                  renderSourceActions,
                  renderDirectoryActions,
                  renderResourceActions,
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function createColumns(
  input: Pick<
    Props,
    | "onOpenSource"
    | "onOpenDirectory"
    | "onSelectResource"
    | "renderSourceActions"
    | "renderDirectoryActions"
    | "renderResourceActions"
    | "renderResourcePreviewAction"
    | "confirmItemId"
    | "batchOnlyItemIds"
    | "resourceSelectable"
  >,
): AppTableColumnDef<BrowserItem>[] {
  return [
    {
      id: "name",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Name")} />
      ),
      size: 520,
      cell: ({ row }) => {
        const item = row.original;
        const blocked = hasBlockingPreviewAction(
          item,
          input.renderResourcePreviewAction,
        );
        const wrongKind =
          item.kind === "resource" && input.resourceSelectable?.(item.resource) === false;
        const selected = row.getIsSelected();
        const confirms =
          item.kind === "resource" && input.confirmItemId === item.id;
        const batchOnly =
          item.kind === "resource" &&
          selected &&
          (input.batchOnlyItemIds?.has(item.id) ||
            (input.confirmItemId != null && item.id !== input.confirmItemId));
        return (
          <button
            type="button"
            className={cn(
              "flex min-w-0 items-center gap-3 text-left",
              wrongKind ? "cursor-default" : "hover:underline",
              confirms && "font-medium text-primary",
              batchOnly && "text-muted-foreground",
            )}
            aria-disabled={wrongKind || undefined}
            aria-pressed={confirms ? true : undefined}
            title={
              wrongKind
                ? t("This file type cannot be selected for this field")
                : name(item)
            }
            onClick={() => {
              if (blocked || wrongKind) return;
              item.kind === "resource"
                ? input.onSelectResource?.(item.resource)
                : open(item, input.onOpenSource, input.onOpenDirectory);
            }}
          >
            <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/30">
              {item.kind === "resource" ? (
                <ResourceVisual
                  resource={item.resource}
                  iconClassName="size-5 text-muted-foreground"
                  sizes="40px"
                />
              ) : (
                <FolderVisual className="size-5" />
              )}
            </div>
            <span className="min-w-0 truncate font-medium">{name(item)}</span>
          </button>
        );
      },
    },
    {
      id: "type",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Type")} />
      ),
      size: 100,
      cell: ({ row }) => (
        <Badge variant="outline">{t(kindLabel(row.original))}</Badge>
      ),
    },
    {
      id: "status",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Status")} />
      ),
      size: 100,
      cell: ({ row }) =>
        row.original.kind === "resource" ? (
          <Badge
            variant={
              row.original.resource.resolution === "missing"
                ? "destructive"
                : "secondary"
            }
          >
            {t(
              resourceStatusLabel(
                row.original.resource.extensionStatus ??
                  row.original.resource.resolution,
              ),
            )}
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      id: "actions",
      header: "",
      size: 160,
      cell: ({ row }) => (
        <div className="flex justify-end gap-1">
          {actions(
            row.original,
            input.renderSourceActions,
            input.renderDirectoryActions,
            input.renderResourceActions,
          )}
        </div>
      ),
    },
  ];
}
function State({
  title,
  description,
  error,
  onRetry,
  action,
}: {
  title: string;
  description?: string;
  error?: boolean;
  onRetry?: () => void;
  action?: React.ReactNode;
}) {
  return (
    <div className="py-10">
      <Empty className="mx-auto max-w-md">
        <EmptyMedia variant="icon" className="bg-muted text-muted-foreground">
          {error ? (
            <CircleAlert className="size-5" />
          ) : (
            <Inbox className="size-5" />
          )}
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{t(title)}</EmptyTitle>
          {description ? (
            <EmptyDescription>{t(description)}</EmptyDescription>
          ) : null}
        </EmptyHeader>
        {onRetry ? (
          <Button type="button" variant="outline" onClick={onRetry}>
            {t("Try again")}</Button>
        ) : null}
        {action}
      </Empty>
    </div>
  );
}
function hasBlockingPreviewAction(
  item: BrowserItem,
  render?: Props["renderResourcePreviewAction"],
) {
  return (
    item.kind === "resource" && Boolean(render?.(item.resource))
  );
}
function open(
  item: BrowserItem,
  onSource?: Props["onOpenSource"],
  onDirectory?: Props["onOpenDirectory"],
) {
  if (item.kind === "source") onSource?.(item.source);
  if (item.kind === "directory") onDirectory?.(item.directory);
}
function name(item: BrowserItem) {
  return item.kind === "source"
    ? item.source.label
    : item.kind === "directory"
      ? item.directory.name
      : item.resource.title;
}
function kindLabel(item: BrowserItem) {
  if (item.kind === "source") return item.source.providerKey;
  if (item.kind === "directory") return "Folder";
  const type = item.resource.assetType;
  return typeof type === "string" ? cmsBrowserAssetKindLabel(type) : type;
}

function resourceStatusLabel(value: string) {
  if (value === "missing") return msg("Missing");
  if (value === "active") return "Active";
  if (value === "inactive") return "Inactive";
  if (value === "linked") return msg("Linked");
  if (value === "ready") return msg("Ready");
  return value;
}
function ResourceVisual({
  resource,
  sizes,
  iconClassName,
  imageClassName,
}: {
  resource: CmsAssetResource;
  sizes: string;
  iconClassName: string;
  imageClassName?: string;
}) {
  return (
    <CmsAssetCardVisual
      title={resource.title}
      assetType={resource.assetType}
      providerKey={resource.providerKey}
      resourceId={resource.resourceId}
      poster={resource.poster}
      posterExtensionId={resource.posterExtensionId}
      mimeType={
        resolveCmsBrowseAssetPreviewMime(resource) ?? `${resource.assetType}/`
      }
      fileUrl={fileUrl(resource)}
      sizes={sizes}
      iconClassName={iconClassName}
      imageClassName={imageClassName}
      className="size-full"
    />
  );
}
function fileUrl(resource: CmsAssetResource) {
  return resource.delivery?.type === "file"
    ? cmsAssetBrowserUrl(resource.delivery.url)
    : undefined;
}
function actions(
  item: BrowserItem,
  source?: Props["renderSourceActions"],
  directory?: Props["renderDirectoryActions"],
  resource?: Props["renderResourceActions"],
) {
  return item.kind === "source"
    ? source?.(item.source)
    : item.kind === "directory"
      ? directory?.(item.directory)
      : resource?.(item.resource);
}
