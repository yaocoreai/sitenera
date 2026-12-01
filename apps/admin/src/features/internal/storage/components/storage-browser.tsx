import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ClipboardPaste,
  Copy,
  FolderPlus,
  House,
  LayoutGrid,
  List,
  MoreHorizontal,
  Scissors,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import type {
  ColumnOrderState,
  RowSelectionState,
  Updater,
  VisibilityState,
} from "@tanstack/react-table";

import {
  browseStorageEntries as browseEntries,
  createStorageFolder as createFolder,
  deleteManagedFile,
  deletePublicStorageFolder,
  issueManagedUploadTicket,
  listStorageMounts,
  pasteStorageEntries,
  updateManagedFile,
  updateStorageFolder,
} from "../lib/files-api";
import { AppDataPagination, AppDataView } from "@admin/common/data";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";
import { Input } from "@admin/common/ui/input";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@admin/common/ui/breadcrumb";
import { type FileSystemItem } from "./file-columns";
import {
  FilePreviewLightbox,
  FileVisual,
  FolderVisual,
} from "@admin/common/form/upload";
import { FileEditorDialog, type FileEditorFormValues } from "./file-editor-dialog";
import { FileUploadDialog } from "./file-upload-dialog";
import { FolderEditorDialog } from "./folder-editor-dialog";
import {
  StorageMountSelect,
  type StorageMountOption,
} from "./storage-mount-select";
import {
  useFilePreview,
  useFileVisualPreviewUrls,
} from "../hooks/use-file-preview";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { formatBytes } from "@admin/common/utils/format";
import {
  DEFAULT_STORAGE_MOUNT_KEY,
  filterStorageFilesByVisibility,
  formatDateTime,
  getManagedFileDisplayName,
  getVisibilityMeta,
  isPreviewableFile,
  toErrorMessage,
  type FileClipboardEntry,
  type FileClipboardMode,
  type FileFolderNode,
  type FileItem,
} from "../lib/files";
import { cn } from "@admin/common/utils/style";
import { cutItemRowClassName } from "@admin/common/ui/cut-item-row";
import { CutItemVeil } from "@admin/common/ui/cut-item-veil";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";
import { pastedStorageTargets } from "../lib/paste-plan";
import { managedFilePublishedAddress } from "../lib/published-address";
import {
  readStorageSelectorLocation,
  storageSelectorDropsMount,
  storageSelectorInitialLocation,
  writeStorageSelectorLocation,
} from "../lib/selector-location";

const pageSizeOptions = [50, 100, 150, 200];
const emptyFiles: FileItem[] = [];

function storageMountOption(key: string): StorageMountOption {
  return {
    key,
    label: key === DEFAULT_STORAGE_MOUNT_KEY ? msg("Public") : key === "asset" ? "Asset" : key,
    kind: key === DEFAULT_STORAGE_MOUNT_KEY ? "public" : "site",
  };
}

type FileFilters = { keyword: string };
type StorageClipboard = {
  mountKey: string;
  sourceFolderId: string | null;
  mode: FileClipboardMode;
  entries: FileClipboardEntry[];
};
type FolderEditorState =
  | { mode: "create" }
  | { mode: "edit"; folder: FileFolderNode };

export type StorageBrowserProps = {
  /** A folder click opens that folder in both modes. The corner control selects
   *  it whenever batch actions are available. Batch copy, cut, paste, and delete
   *  follow allowManage in both modes.
   *  Single-file select keeps one confirm target: the file just added, or the selected file that was clicked. */
  mode: "select" | "manage";
  className?: string;
  allowManage?: boolean;
  /** When provided, locks the mount selector to this value. */
  mountKey?: string;
  visibility?: "all" | "public" | "private";
  /** select mode only: allow selecting multiple files. */
  multiple?: boolean;
  createUploadTicket?: (file: File) => Promise<string>;
  resolveDeliveryPathPrefix?: (file: File) => string | undefined;
  deliveryPathConflict?: "error" | "random-suffix";
  /** select mode: called whenever the file selection changes. */
  onSelectedFilesChange?: (files: FileItem[]) => void;
  /** Slot rendered below the browser content. */
  footer?: React.ReactNode;
  /**
   * Scroll the file list inside this panel. Leave unset so the page
   * scrollbar moves the cards.
   */
  contained?: boolean;
};

function isCutStorageItem(
  clipboard: StorageClipboard | undefined,
  mountKey: string,
  item: FileSystemItem,
) {
  if (!clipboard || clipboard.mode !== "move" || clipboard.mountKey !== mountKey) {
    return false;
  }
  if (item.type === "folder") {
    return clipboard.entries.some(
      (entry) => entry.kind === "folder" && entry.id === item.node.id,
    );
  }
  return clipboard.entries.some(
    (entry) => entry.kind === "file" && entry.id === item.node.id,
  );
}

function toClipboardEntry(item: FileSystemItem): FileClipboardEntry {
  if (item.type === "folder") {
    return {
      kind: "folder",
      id: item.node.id,
      name: item.node.name,
      parentId: item.node.parentId,
      path: item.node.path,
    };
  }
  return {
    kind: "file",
    id: item.node.id,
    name: getManagedFileDisplayName(item.node),
    folderId: item.node.folderId,
    folderPath: item.node.folderPath,
  };
}

function createBrowserColumns(input: {
  canPaste: boolean;
  getFileVisualUrl: (file: FileItem) => string | undefined;
  onNavigateFolder: (folder: FileFolderNode) => void;
  onPreviewFile?: (file: FileItem) => void;
  onCopyItem?: (item: FileSystemItem) => void;
  onCutItem?: (item: FileSystemItem) => void;
  onPaste?: () => void;
  onEditFolder?: (folder: FileFolderNode) => void;
  onEditFile?: (file: FileItem) => void;
  onDeleteFolder?: (folder: FileFolderNode) => void;
  onDeleteFile?: (file: FileItem) => void;
  singleFileConfirm?: boolean;
  confirmFileId?: string | null;
  onUseFile?: (file: FileItem) => void;
}): AppTableColumnDef<FileSystemItem>[] {
  return [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Name")} />
      ),
      size: 500,
      meta: { label: "Name" },
      cell: ({ row }) => {
        const item = row.original;
        if (item.type === "folder") {
          return (
            <button
              type="button"
              className="flex items-center gap-3 text-left hover:underline"
              onClick={() => input.onNavigateFolder(item.node)}
            >
              <div className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/30">
                <FolderVisual className="size-5" />
              </div>
              <div className="min-w-0 break-all font-medium whitespace-normal">
                {item.node.name}
              </div>
            </button>
          );
        }
        const file = item.node;
        const displayName = getManagedFileDisplayName(file);
        const isConfirmTarget =
          input.singleFileConfirm &&
          row.getIsSelected() &&
          file.id === input.confirmFileId;
        const isBatchOnly =
          input.singleFileConfirm && row.getIsSelected() && !isConfirmTarget;
        const content = (
          <>
            <div
              className={cn(
                "relative size-10 shrink-0 overflow-hidden rounded-md border bg-muted/30",
                isConfirmTarget && "border-primary ring-2 ring-primary/80",
                isBatchOnly &&
                  "border-muted-foreground/40 ring-2 ring-muted-foreground/30",
              )}
            >
              <FileVisual
                mimeType={file.mimeType}
                url={input.getFileVisualUrl(file)}
                name={displayName}
                iconClassName="size-5 text-muted-foreground"
                sizes="40px"
              />
            </div>
            <div className="min-w-0 break-all font-medium whitespace-normal">
              {displayName}
            </div>
          </>
        );
        if (input.singleFileConfirm && input.onUseFile) {
          return (
            <button
              type="button"
              className="flex items-center gap-3 text-left"
              aria-pressed={isConfirmTarget}
              onClick={() => input.onUseFile?.(file)}
            >
              {content}
            </button>
          );
        }
        return <div className="flex items-center gap-3 text-left">{content}</div>;
      },
    },
    {
      id: "size",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Size")} />
      ),
      size: 60,
      meta: { label: "Size" },
      cell: ({ row }) => {
        const item = row.original;
        if (item.type === "folder")
          return <span className="text-muted-foreground">-</span>;
        return formatBytes(item.node.sizeBytes);
      },
    },
    {
      id: "visibility",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Visibility")} />
      ),
      size: 60,
      meta: { label: "Visibility" },
      cell: ({ row }) => {
        const item = row.original;
        if (item.type === "folder")
          return <span className="text-muted-foreground">-</span>;
        const meta = getVisibilityMeta(item.node.visibility);
        return <Badge variant={meta.variant}>{t(meta.label)}</Badge>;
      },
    },
    {
      id: "updatedAt",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Updated at")} />
      ),
      size: 100,
      meta: { label: "Updated at" },
      cell: ({ row }) => formatDateTime(row.original.node.updatedAt),
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 60,
      meta: { label: "Actions" },
      cell: ({ row }) => (
        <ItemActionsMenu
          item={row.original}
          canPaste={input.canPaste}
          onNavigateFolder={input.onNavigateFolder}
          onPreviewFile={input.onPreviewFile}
          onCopyItem={input.onCopyItem}
          onCutItem={input.onCutItem}
          onPaste={input.onPaste}
          onEditFolder={input.onEditFolder}
          onEditFile={input.onEditFile}
          onDeleteFolder={input.onDeleteFolder}
          onDeleteFile={input.onDeleteFile}
        />
      ),
    },
  ];
}

function ItemActionsMenu({
  item,
  canPaste,
  onNavigateFolder,
  onPreviewFile,
  onCopyItem,
  onCutItem,
  onPaste,
  onEditFolder,
  onEditFile,
  onDeleteFolder,
  onDeleteFile,
}: {
  item: FileSystemItem;
  canPaste?: boolean;
  onNavigateFolder: (folder: FileFolderNode) => void;
  onPreviewFile?: (file: FileItem) => void;
  onCopyItem?: (item: FileSystemItem) => void;
  onCutItem?: (item: FileSystemItem) => void;
  onPaste?: () => void;
  onEditFolder?: (folder: FileFolderNode) => void;
  onEditFile?: (file: FileItem) => void;
  onDeleteFolder?: (folder: FileFolderNode) => void;
  onDeleteFile?: (file: FileItem) => void;
}) {
  const label =
    item.type === "folder"
      ? item.node.name
      : getManagedFileDisplayName(item.node);
  const canPreview =
    item.type === "file" &&
    Boolean(onPreviewFile) &&
    isPreviewableFile(item.node);
  const publishedAddress = item.type === "file" ? managedFilePublishedAddress(item.node) : "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className="size-8"
          aria-label={t("Actions for {label}", { label: label })}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
        {item.type === "folder" ? (
          <DropdownMenuItem onClick={() => onNavigateFolder(item.node)}>
            {t("Open")}</DropdownMenuItem>
        ) : null}
        {canPreview ? (
          <DropdownMenuItem onClick={() => onPreviewFile?.(item.node)}>
            {t("Preview")}</DropdownMenuItem>
        ) : null}
        {publishedAddress ? (
          <DropdownMenuItem
            onClick={() => {
              void copyTextToClipboard(publishedAddress)
                .then(() => toast.success(t("Published URL copied")))
                .catch((error: unknown) =>
                  toast.error(
                    error instanceof Error
                      ? t(error.message)
                      : t("Failed to copy published URL"),
                  ),
                );
            }}
          >
            {t("Copy published URL")}
          </DropdownMenuItem>
        ) : null}
        {onCopyItem ? (
          <DropdownMenuItem onClick={() => onCopyItem(item)}>{t("Copy")}</DropdownMenuItem>
        ) : null}
        {onCutItem ? (
          <DropdownMenuItem onClick={() => onCutItem(item)}>{t("Cut")}</DropdownMenuItem>
        ) : null}
        {canPaste && onPaste ? (
          <DropdownMenuItem onClick={onPaste}>{t("Paste")}</DropdownMenuItem>
        ) : null}
        {item.type === "folder" && onEditFolder ? (
          <DropdownMenuItem onClick={() => onEditFolder(item.node)}>
            {t("Edit")}</DropdownMenuItem>
        ) : null}
        {item.type === "file" && onEditFile ? (
          <DropdownMenuItem onClick={() => onEditFile(item.node)}>
            {t("Edit")}</DropdownMenuItem>
        ) : null}
        {item.type === "folder" && onDeleteFolder ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onDeleteFolder(item.node)}
          >
            {t("Delete")}</DropdownMenuItem>
        ) : null}
        {item.type === "file" && onDeleteFile ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onDeleteFile(item.node)}
          >
            {t("Delete")}</DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function StorageBrowser({
  mode,
  className,
  allowManage = true,
  mountKey,
  visibility = "all",
  multiple = false,
  createUploadTicket,
  resolveDeliveryPathPrefix,
  deliveryPathConflict,
  onSelectedFilesChange,
  footer,
  contained = false,
}: StorageBrowserProps) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const [initialLocation] = useState(() =>
    storageSelectorInitialLocation(
      mountKey,
      mode === "select" ? readStorageSelectorLocation() : undefined,
      DEFAULT_STORAGE_MOUNT_KEY,
    ),
  );
  const [activeMountKey, setActiveMountKey] = useState(initialLocation.mountKey);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(
    initialLocation.directory,
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]);
  const [filters, setFilters] = useState<FileFilters>({ keyword: "" });
  const [searchInput, setSearchInput] = useState("");
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [confirmFileId, setConfirmFileId] = useState<string | null>(null);
  const rowSelectionRef = useRef(rowSelection);
  rowSelectionRef.current = rowSelection;
  const [clipboard, setClipboard] = useState<StorageClipboard>();
  const [pendingPasteIds, setPendingPasteIds] = useState<{
    ids: string[];
    requestedAt: number;
  } | null>(null);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [folderEditor, setFolderEditor] = useState<FolderEditorState>();
  const [editingFile, setEditingFile] = useState<FileItem>();
  const [previewIndex, setPreviewIndex] = useState(-1);

  const mountLocked = Boolean(mountKey);
  const isManageMode = mode === "manage";

  const resolveUploadTicket =
    createUploadTicket ??
    (async (file: File) =>
      issueManagedUploadTicket({ maxFileSize: Math.max(1, file.size) }));
  const canUpload = allowManage;
  const canManage = allowManage;
  const activeDeliveryPathConflict = deliveryPathConflict ?? "random-suffix";
  const activeSearchKeyword = filters.keyword.trim();
  const isSearchingFiles = activeSearchKeyword.length > 0;

  const externalMountKey = mountKey ?? DEFAULT_STORAGE_MOUNT_KEY;
  const [trackedExternalMountKey, setTrackedExternalMountKey] = useState(externalMountKey);
  if (trackedExternalMountKey !== externalMountKey) {
    setTrackedExternalMountKey(externalMountKey);
    setRowSelection({});
    setConfirmFileId(null);
    setActiveMountKey(externalMountKey);
    setSelectedFolderId(null);
    setPage(1);
    if (mode === "select") {
      writeStorageSelectorLocation({ mountKey: externalMountKey, directory: null });
    }
    setClipboard(undefined);
    setPendingPasteIds(null);
    setFolderEditor(undefined);
    setEditingFile(undefined);
  }

  const mountsQuery = useQuery({
    queryKey: ["files", "mounts"],
    enabled: !mountLocked,
    queryFn: () => listStorageMounts(),
  });

  const browserQueryKey = useMemo(
    () =>
      [
        "files",
        "browser",
        {
          mountKey: activeMountKey,
          keyword: activeSearchKeyword || undefined,
          visibility,
          folderId: selectedFolderId ?? undefined,
        },
      ] as const,
    [activeMountKey, activeSearchKeyword, selectedFolderId, visibility],
  );

  const browserQuery = useQuery({
    queryKey: browserQueryKey,
    queryFn: () =>
      browseEntries({
        mountKey: activeMountKey,
        keyword: activeSearchKeyword || undefined,
        visibility: "all",
        folderId: selectedFolderId ?? undefined,
      }),
  });

  const refreshBrowser = async () => {
    await queryClient.invalidateQueries({ queryKey: ["files", "browser"] });
  };

  const allFiles = useMemo(
    () =>
      filterStorageFilesByVisibility(
        browserQuery.data?.files ?? emptyFiles,
        visibility,
      ),
    [browserQuery.data?.files, visibility],
  );
  const directories = useMemo(
    () => browserQuery.data?.directories ?? [],
    [browserQuery.data?.directories],
  );
  const fileVisualPreviewUrls = useFileVisualPreviewUrls(allFiles);
  const previewableFiles = useMemo(
    () => allFiles.filter((file) => isPreviewableFile(file)),
    [allFiles],
  );
  const previewFile =
    previewIndex >= 0 ? (previewableFiles[previewIndex] ?? null) : null;
  const { lightboxPreview, mediaPreview, setLightboxPreviewResult } =
    useFilePreview(previewFile);
  const previewLightboxFiles = useMemo(
    () =>
      previewableFiles.map((file) => ({
        id: file.id,
        url: file.url ?? fileVisualPreviewUrls[file.id],
        name: getManagedFileDisplayName(file),
        type: file.mimeType,
      })),
    [fileVisualPreviewUrls, previewableFiles],
  );
  const openPreview = (file: FileItem) => {
    const index = previewableFiles.findIndex((item) => item.id === file.id);
    if (index < 0) return;
    setPreviewIndex(index);
  };
  const selectedFolderPath = selectedFolderId;

  const fileSystemItems = useMemo<FileSystemItem[]>(() => {
    const folderItems: FileSystemItem[] = directories.map((folder) => ({
      type: "folder",
      id: `folder-${folder.id}`,
      node: folder,
    }));
    const fileItems: FileSystemItem[] = allFiles.map((file) => ({
      type: "file",
      id: `file-${file.id}`,
      node: file,
    }));
    return [...folderItems, ...fileItems];
  }, [allFiles, directories]);

  const totalItemCount = fileSystemItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItemCount / pageSize));
  const currentPage = Math.min(page, totalPages);
  useEffect(() => {
    if (!pendingPasteIds) return;
    if (browserQuery.isFetching) return;
    if (browserQuery.isError) {
      setPendingPasteIds(null);
      return;
    }
    if (browserQuery.dataUpdatedAt < pendingPasteIds.requestedAt) return;
    const present = pendingPasteIds.ids.filter((id) =>
      fileSystemItems.some((item) => item.id === id),
    );
    if (!present.length) {
      setPendingPasteIds(null);
      return;
    }
    const firstIndex = fileSystemItems.findIndex((item) => present.includes(item.id));
    const targetPage = Math.floor(firstIndex / pageSize) + 1;
    if (page !== targetPage) {
      setPage(targetPage);
      return;
    }
    const start = (targetPage - 1) * pageSize;
    const visible = new Set(
      fileSystemItems.slice(start, start + pageSize).map((item) => item.id),
    );
    const next: RowSelectionState = {};
    for (const id of present) {
      if (visible.has(id)) next[id] = true;
    }
    rowSelectionRef.current = next;
    setRowSelection(next);
    if (!isManageMode && !multiple) {
      const fileId = present.find(
        (id) => id.startsWith("file-") && visible.has(id),
      );
      setConfirmFileId(fileId ? fileId.slice("file-".length) : null);
    }
    setPendingPasteIds(null);
  }, [
    browserQuery.dataUpdatedAt,
    browserQuery.isError,
    browserQuery.isFetching,
    fileSystemItems,
    isManageMode,
    multiple,
    page,
    pageSize,
    pendingPasteIds,
  ]);
  const pagedItems = useMemo(
    () =>
      fileSystemItems.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize,
      ),
    [currentPage, fileSystemItems, pageSize],
  );

  const breadcrumbs = useMemo(
    () => browserQuery.data?.breadcrumbs ?? [{ id: null, name: "/" }],
    [browserQuery.data?.breadcrumbs],
  );
  const listedMounts = mountsQuery.data ?? [];
  const dropRememberedMount = mode === "select"
    && !mountLocked
    && storageSelectorDropsMount(
      listedMounts.map((mount) => mount.key),
      activeMountKey,
      mountsQuery.isFetching,
    );
  useEffect(() => {
    if (!dropRememberedMount) return;
    setActiveMountKey(DEFAULT_STORAGE_MOUNT_KEY);
    setSelectedFolderId(null);
    writeStorageSelectorLocation({
      mountKey: DEFAULT_STORAGE_MOUNT_KEY,
      directory: null,
    });
  }, [dropRememberedMount]);

  const mounts = useMemo<StorageMountOption[]>(() => {
    if (mountLocked && mountKey) return [storageMountOption(mountKey)];
    const options = listedMounts.length > 0
      ? [...listedMounts]
      : [storageMountOption(DEFAULT_STORAGE_MOUNT_KEY)];
    if (mode === "select" && !options.some((item) => item.key === activeMountKey)) {
      options.push(storageMountOption(activeMountKey));
    }
    return options;
  }, [activeMountKey, listedMounts, mode, mountKey, mountLocked]);

  const selectedFiles = useMemo(() => {
    const files = pagedItems.flatMap((item) =>
      item.type === "file" && rowSelection[item.id] ? [item.node] : [],
    );
    if (isManageMode || multiple) return files;
    const confirmed = files.filter((file) => file.id === confirmFileId);
    if (confirmed.length === 1) return confirmed;
    return files.length === 1 ? files : [];
  }, [confirmFileId, isManageMode, multiple, pagedItems, rowSelection]);

  const selectedItems = useMemo(
    () => pagedItems.filter((item) => rowSelection[item.id]),
    [pagedItems, rowSelection],
  );

  // Notify parent when selected files change (select mode).
  useEffect(() => {
    onSelectedFilesChange?.(selectedFiles);
  }, [selectedFiles, onSelectedFilesChange]);

  const navigateFolder = (folderId: string | null, nextMountKey = activeMountKey) => {
    setSelectedFolderId(folderId);
    setRowSelection({});
    setConfirmFileId(null);
    setPendingPasteIds(null);
    setPage(1);
    if (mode === "select") {
      writeStorageSelectorLocation({ mountKey: nextMountKey, directory: folderId });
    }
  };

  const resolveConfirmFileId = (
    previous: RowSelectionState,
    next: RowSelectionState,
    current: string | null,
  ) => {
    const added = Object.keys(next).flatMap((key) => {
      if (!next[key] || previous[key] || !key.startsWith("file-")) return [];
      return [key.slice("file-".length)];
    });
    if (added.length === 1) return added[0] ?? null;
    if (current && next[`file-${current}`]) return current;
    if (added.length > 1) return added[added.length - 1] ?? null;
    const selected = Object.keys(next).flatMap((key) =>
      next[key] && key.startsWith("file-") ? [key.slice("file-".length)] : [],
    );
    return selected.length === 1 ? (selected[0] ?? null) : null;
  };

  const commitSelection = (next: RowSelectionState) => {
    const visible = new Set(pagedItems.map((item) => item.id));
    const pageOnly: RowSelectionState = {};
    for (const [id, selected] of Object.entries(next)) {
      if (selected && visible.has(id)) pageOnly[id] = true;
    }
    const previous = rowSelectionRef.current;
    rowSelectionRef.current = pageOnly;
    if (!isManageMode && !multiple) {
      setConfirmFileId((current) =>
        resolveConfirmFileId(previous, pageOnly, current),
      );
    }
    setRowSelection(pageOnly);
  };

  const useSingleFile = (file: FileItem) => {
    const key = `file-${file.id}`;
    if (rowSelectionRef.current[key]) {
      setConfirmFileId(file.id);
      return;
    }
    commitSelection({ ...rowSelectionRef.current, [key]: true });
  };

  const copyOrCut = (clipMode: FileClipboardMode, items: FileSystemItem[]) => {
    if (!items.length) return;
    setClipboard({
      mountKey: activeMountKey,
      sourceFolderId: selectedFolderId,
      mode: clipMode,
      entries: items.map(toClipboardEntry),
    });
    toast.success(
      t(
        items.length === 1
          ? clipMode === "copy" ? msg("Copied {count} item") : msg("Cut {count} item")
          : clipMode === "copy" ? msg("Copied {count} items") : msg("Cut {count} items"),
        { count: items.length },
      ),
    );
  };

  const pasteClipboard = async () => {
    if (!clipboard) return;
    if (clipboard.mountKey !== activeMountKey) {
      toast.error(t("Items can only be pasted within the same Storage mount"));
      return;
    }
    if (
      !(await confirm({
        title: msg("Confirm paste?"),
        description: clipboard.entries.length === 1 ? t("{action} 1 selected item to the current folder.", { action: t(clipboard.mode === "copy" ? "Copy" : msg("Move")) }) : t("{action} {length} selected items to the current folder.", { action: t(clipboard.mode === "copy" ? "Copy" : msg("Move")), length: clipboard.entries.length }),
      }))
    )
      return;
    try {
      const result = await pasteStorageEntries({
        mountKey: activeMountKey,
        mode: clipboard.mode,
        targetFolderId: selectedFolderId,
        entries: clipboard.entries.map((entry) => ({
          kind: entry.kind,
          id: entry.id,
        })),
      });
      toast.success(
        t(
          clipboard.entries.length === 1
            ? clipboard.mode === "copy" ? "{count} item copied" : "{count} item moved"
            : clipboard.mode === "copy" ? "{count} items copied" : "{count} items moved",
          { count: clipboard.entries.length },
        ),
      );
      const targets = pastedStorageTargets({
        mode: clipboard.mode,
        targetFolderId: selectedFolderId,
        entries: clipboard.entries.map((entry) => ({
          kind: entry.kind,
          id: entry.id,
          name: entry.name,
          folderPath: entry.kind === "file" ? entry.folderPath : undefined,
        })),
        fileCopies: result.fileCopies,
      });
      setPendingPasteIds({
        ids: [
          ...targets.folderPaths.map((path) => `folder-${path}`),
          ...targets.fileIds.map((fileId) => `file-${fileId}`),
        ],
        requestedAt: Date.now(),
      });
      setClipboard(undefined);
      commitSelection({});
      await refreshBrowser();
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Failed to paste items")));
    }
  };

  const createFolderMutation = useMutation({
    mutationFn: (payload: Parameters<typeof createFolder>[0]) =>
      createFolder({
        ...payload,
        mountKey: activeMountKey,
        visibility: visibility === "private" ? "private" : "public",
      }),
    onSuccess: async (folder) => {
      toast.success(t("Created folder {name}", { name: folder.name }));
      setFolderEditor(undefined);
      await refreshBrowser();
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to create folder")));
    },
  });

  const updateFolderMutation = useMutation({
    mutationFn: (payload: { folderId: string; name: string }) =>
      updateStorageFolder({
        ...payload,
        mountKey: activeMountKey,
      }),
    onSuccess: async (folder) => {
      toast.success(t("Updated folder {name}", { name: folder.name }));
      setFolderEditor(undefined);
      await refreshBrowser();
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to update folder")));
    },
  });

  const updateFileMutation = useMutation({
    mutationFn: (payload: {
      file: FileItem;
      values: FileEditorFormValues;
    }) =>
      updateManagedFile({
        objectKey: payload.file.objectKey,
        mountKey: activeMountKey,
        directory: payload.file.folderPath ?? undefined,
        deliveryPath: payload.values.deliveryPath,
        visibility: payload.values.visibility,
      }),
    onSuccess: async () => {
      toast.success(t("Updated file"));
      setEditingFile(undefined);
      await refreshBrowser();
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to update file")));
    },
  });

  const removeFolder = async (folder: FileFolderNode) => {
    if (
      !(await confirm({
        title: msg("Delete folder?"),
        description: t("Delete folder {name} and its contents.", { name: folder.name }),
        variant: "destructive",
      }))
    )
      return;
    try {
      await deletePublicStorageFolder(folder.id, activeMountKey);
      toast.success(t("Deleted folder {name}", { name: folder.name }));
      const next = { ...rowSelectionRef.current };
      delete next[`folder-${folder.id}`];
      commitSelection(next);
      await refreshBrowser();
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Failed to delete folder")));
    }
  };

  const removeFile = async (file: FileItem) => {
    if (
      !(await confirm({
        title: msg("Delete file?"),
        description: t("Delete {name}.", { name: getManagedFileDisplayName(file) }),
        variant: "destructive",
      }))
    )
      return;
    try {
      await deleteManagedFile(file);
      toast.success(t("Deleted {name}", { name: getManagedFileDisplayName(file) }));
      const next = { ...rowSelectionRef.current };
      delete next[`file-${file.id}`];
      commitSelection(next);
      await refreshBrowser();
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Failed to delete file")));
    }
  };

  const batchDelete = async () => {
    if (!selectedItems.length) return;
    const count = selectedItems.length;
    if (
      !(await confirm({
        title: (count === 1 ? t("Delete 1 item?") : t("Delete {count} items?", { count: count })),
        description: (count === 1 ? t("Permanently delete 1 selected item.") : t("Permanently delete {count} selected items.", { count: count })),
        variant: "destructive",
      }))
    )
      return;
    try {
      for (const item of selectedItems) {
        if (item.type === "folder") {
          await deletePublicStorageFolder(item.node.id, activeMountKey);
        } else {
          await deleteManagedFile(item.node);
        }
      }
      toast.success((count === 1 ? t("Deleted 1 item") : t("Deleted {count} items", { count: count })));
      commitSelection({});
      await refreshBrowser();
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Failed to delete selected items")));
    }
  };

  const canPaste = clipboard?.mountKey === activeMountKey;
  const canArrange = isManageMode || canManage;
  const batchSelection = canArrange
    ? {
        count: selectedItems.length,
        onClear: () => commitSelection({}),
        actions: [
          {
            key: "copy",
            label: "Copy",
            icon: <Copy className="size-4" />,
            onClick: () => copyOrCut("copy", selectedItems),
          },
          {
            key: "cut",
            label: "Cut",
            icon: <Scissors className="size-4" />,
            onClick: () => copyOrCut("move", selectedItems),
          },
          {
            key: "paste",
            label: "Paste",
            icon: <ClipboardPaste className="size-4" />,
            requiresSelection: false,
            disabled: !canPaste,
            onClick: () => void pasteClipboard(),
          },
          {
            key: "delete",
            label: "Delete",
            icon: <Trash2 className="size-4" />,
            variant: "destructive" as const,
            onClick: () => void batchDelete(),
          },
        ],
      }
    : undefined;

  const columns = useMemo(
    () =>
      createBrowserColumns({
        canPaste: canPaste ?? false,
        getFileVisualUrl: (file) => fileVisualPreviewUrls[file.id],
        onNavigateFolder: (folder) => navigateFolder(folder.id),
        onPreviewFile: openPreview,
        onCopyItem: canArrange ? (item) => copyOrCut("copy", [item]) : undefined,
        onCutItem: canArrange ? (item) => copyOrCut("move", [item]) : undefined,
        onPaste: canArrange && canPaste ? () => void pasteClipboard() : undefined,
        onEditFolder: canManage
          ? (folder) => setFolderEditor({ mode: "edit", folder })
          : undefined,
        onEditFile: canManage ? (file) => setEditingFile(file) : undefined,
        onDeleteFolder: canManage ? removeFolder : undefined,
        onDeleteFile: canManage ? removeFile : undefined,
        singleFileConfirm: !isManageMode && !multiple,
        confirmFileId,
        onUseFile: useSingleFile,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canManage, canArrange, canPaste, fileVisualPreviewUrls, confirmFileId, isManageMode, multiple],
  );

  const showPage = (nextPage: number) => {
    if (nextPage === page) return;
    commitSelection({});
    setPage(nextPage);
  };
  const showPageSize = (nextPageSize: number) => {
    if (nextPageSize === pageSize) return;
    commitSelection({});
    setPageSize(nextPageSize);
    setPage(1);
  };
  const handleSearch = () => {
    const keyword = searchInput.trim();
    if (keyword === filters.keyword) return;
    commitSelection({});
    setFilters({ keyword });
    setPage(1);
  };

  const handleRowSelectionChange = (updater: Updater<RowSelectionState>) => {
    const previous = rowSelectionRef.current;
    const next = typeof updater === "function" ? updater(previous) : updater;
    commitSelection(next);
  };

  const toggleItemSelection = (item: FileSystemItem) => {
    if (item.type === "folder") {
      navigateFolder(item.node.id);
      return;
    }
    if (
      !isManageMode &&
      !multiple &&
      item.type === "file" &&
      rowSelectionRef.current[item.id] &&
      confirmFileId !== item.node.id
    ) {
      setConfirmFileId(item.node.id);
      return;
    }
    const previous = rowSelectionRef.current;
    const next = { ...previous };
    if (next[item.id]) delete next[item.id];
    else next[item.id] = true;
    commitSelection(next);
  };

  const toggleFolderBatchSelection = (item: FileSystemItem) => {
    const previous = rowSelectionRef.current;
    const next = { ...previous };
    if (next[item.id]) delete next[item.id];
    else next[item.id] = true;
    commitSelection(next);
  };

  const folderEditorDefaultValues = useMemo(() => {
    if (folderEditor?.mode === "edit") return { name: folderEditor.folder.name };
    return { name: "" };
  }, [folderEditor]);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {/* Navigation bar: mount selector + breadcrumbs + view toggle */}
      <div className="flex items-center gap-2 rounded-md border px-3 py-1">
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList>
            <BreadcrumbItem>
              <StorageMountSelect
                mountKey={activeMountKey}
                mounts={mounts}
                disabled={mountLocked}
                onValueChange={(nextMountKey) => {
                  setActiveMountKey(nextMountKey);
                  setClipboard(undefined);
                  navigateFolder(null, nextMountKey);
                }}
              />
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbLink
                className="cursor-pointer"
                aria-label={t("Storage mount root")}
                title={t("Storage mount root")}
                onClick={() => navigateFolder(null)}
              >
                <House className="size-4" />
              </BreadcrumbLink>
            </BreadcrumbItem>
            {breadcrumbs
              .filter((item) => item.name !== "/")
              .map((crumb, index, values) => (
                <React.Fragment key={crumb.id ?? `${crumb.name}-${index}`}>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    {index === values.length - 1 ? (
                      <BreadcrumbPage>{crumb.name}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink
                        className="cursor-pointer"
                        onClick={() => navigateFolder(crumb.id)}
                      >
                        {crumb.name}
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                </React.Fragment>
              ))}
          </BreadcrumbList>
        </Breadcrumb>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={viewMode === "grid" ? "secondary" : "ghost"}
            size="sm"
            className="size-7 px-0"
            aria-label={t("Grid view")}
            onClick={() => setViewMode("grid")}
          >
            <LayoutGrid className="size-4" />
          </Button>
          <Button
            type="button"
            variant={viewMode === "table" ? "secondary" : "ghost"}
            size="sm"
            className="size-7 px-0"
            aria-label={t("Table view")}
            onClick={() => setViewMode("table")}
          >
            <List className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center justify-center gap-2 md:justify-start">
          {canUpload ? (
            <Button
              type="button"
              size="sm"
              onClick={() => setUploadDialogOpen(true)}
            >
              <Upload className="size-4" />
              {t("Upload files")}</Button>
          ) : null}
          {canManage ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setFolderEditor({ mode: "create" })}
            >
              <FolderPlus className="size-4" />
              {t("Create folder")}</Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 md:shrink-0 md:justify-end">
          <div className="flex w-full min-w-0 max-w-[320px] items-center gap-2 md:w-auto">
            <Input
              className="h-8 w-full min-w-0 max-w-[280px] md:w-[280px]"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                handleSearch();
              }}
              placeholder={t("Search current folder and subfolders")}
            />
            <Button
              type="button"
              size="sm"
              className="size-8 shrink-0 px-0"
              aria-label={t("Search")}
              onClick={handleSearch}
            >
              <Search className="size-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Browser content */}
      <div className={cn(contained && "min-h-0 flex-1 overflow-y-auto")}>
        <div className="py-3">
          {viewMode === "grid" ? (
            <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(160px,1fr))]">
              {pagedItems.map((item) => {
                const isSelected = !!rowSelection[item.id];
                const cut = isCutStorageItem(clipboard, activeMountKey, item);
                if (item.type === "folder") {
                  const folder = item.node;
                  const canSelectFolder = isManageMode || canManage;
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "group relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border bg-card text-left transition-colors hover:border-primary/60",
                        isSelected && "border-2 border-primary/80",
                      )}
                      onClick={() => navigateFolder(folder.id)}
                    >
                      {canSelectFolder ? (
                        <button
                          type="button"
                          className="absolute top-2 left-2 z-10"
                          aria-label={t(isSelected ? msg("Deselect folder {name}") : msg("Select folder {name}"), { name: folder.name })}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleFolderBatchSelection(item);
                          }}
                        >
                          <div
                            className={cn(
                              "flex size-5 items-center justify-center rounded-full border transition-opacity",
                              isSelected
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-muted-foreground/40 bg-background text-transparent",
                            )}
                          >
                            <Check className="size-3.5" strokeWidth={3} />
                          </div>
                        </button>
                      ) : null}
                      <div className="flex aspect-square w-full items-center justify-center overflow-hidden bg-muted/30">
                        <FolderVisual className="size-12" />
                      </div>
                      <div className="flex w-full flex-col p-3 text-left">
                        <div
                          className="line-clamp-1 w-full break-all text-sm font-medium"
                          title={folder.name}
                        >
                          {folder.name}
                        </div>
                        <div className="mt-1 flex w-full items-center justify-between text-xs text-muted-foreground">
                          <span>
                            {isSearchingFiles
                              ? t("Search results")
                              : t("{count} items", { count: formatCompactCount(folder.fileCount) })}
                          </span>
                          <span>{t("Folder")}</span>
                        </div>
                      </div>
                      {cut ? <CutItemVeil /> : null}
                      <div
                        className="absolute top-2 right-2 z-10 flex items-center gap-1"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <ItemActionsMenu
                          item={item}
                          canPaste={canPaste ?? false}
                          onNavigateFolder={(next) => navigateFolder(next.id)}
                          onPreviewFile={openPreview}
                          onCopyItem={
                            canArrange
                              ? (next) => copyOrCut("copy", [next])
                              : undefined
                          }
                          onCutItem={
                            canArrange
                              ? (next) => copyOrCut("move", [next])
                              : undefined
                          }
                          onPaste={
                            canArrange && canPaste
                              ? () => void pasteClipboard()
                              : undefined
                          }
                          onEditFolder={
                            canManage
                              ? (next) =>
                                  setFolderEditor({ mode: "edit", folder: next })
                              : undefined
                          }
                          onDeleteFolder={canManage ? removeFolder : undefined}
                        />
                      </div>
                    </div>
                  );
                }

                const file = item.node;
                const displayName = getManagedFileDisplayName(file);
                const confirmsSelection =
                  isManageMode ||
                  multiple ||
                  selectedFiles.some((selected) => selected.id === file.id);
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "group relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border bg-card text-left transition-colors hover:border-primary/60",
                      isSelected &&
                        confirmsSelection &&
                        "border-2 border-primary/80",
                      isSelected &&
                        !confirmsSelection &&
                        "border-2 border-muted-foreground/40",
                    )}
                    onClick={() => toggleItemSelection(item)}
                  >
                    <div className="absolute top-2 left-2 z-10">
                      <div
                        className={cn(
                          "flex size-5 items-center justify-center rounded-full border transition-all",
                          isSelected && confirmsSelection
                            ? "scale-100 border-primary bg-primary text-primary-foreground opacity-100"
                            : isSelected
                              ? "scale-100 border-muted-foreground/40 bg-background text-muted-foreground opacity-100"
                              : "scale-0 border-muted-foreground/30 bg-background opacity-0",
                        )}
                      >
                        <Check className="size-3.5" strokeWidth={3} />
                      </div>
                    </div>
                    <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden bg-muted/30">
                      <FileVisual
                        mimeType={file.mimeType}
                        url={fileVisualPreviewUrls[file.id]}
                        name={displayName}
                        imageClassName="p-3"
                        iconClassName="size-12 text-muted-foreground"
                        sizes="(max-width: 640px) 50vw, 160px"
                      />
                      {file.visibility === "private" ? (
                        <div className="absolute bottom-2 left-2">
                          <Badge
                            variant={
                              getVisibilityMeta(file.visibility).variant
                            }
                            className="px-1.5 py-0.5 text-[10px] font-semibold"
                          >
                            {t(getVisibilityMeta(file.visibility).label)}
                          </Badge>
                        </div>
                      ) : null}
                    </div>
                    <div className="flex w-full flex-col p-3 text-left">
                      <div
                        className="line-clamp-1 w-full break-all text-sm font-medium"
                        title={displayName}
                      >
                        {displayName}
                      </div>
                      <div className="mt-1 flex w-full items-center justify-between text-xs text-muted-foreground">
                        <span>{formatBytes(file.sizeBytes)}</span>
                        <span className="uppercase">
                          {file.extension?.replace(/^\./, "") ?? t("Unknown")}
                        </span>
                      </div>
                    </div>
                    {cut ? <CutItemVeil /> : null}
                    <div
                      className="absolute top-2 right-2 z-10 flex items-center gap-1"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ItemActionsMenu
                        item={item}
                        canPaste={canPaste ?? false}
                        onNavigateFolder={(next) => navigateFolder(next.id)}
                        onPreviewFile={openPreview}
                        onCopyItem={
                          canArrange
                            ? (next) => copyOrCut("copy", [next])
                            : undefined
                        }
                        onCutItem={
                          canArrange
                            ? (next) => copyOrCut("move", [next])
                            : undefined
                        }
                        onPaste={
                          canArrange && canPaste
                            ? () => void pasteClipboard()
                            : undefined
                        }
                        onEditFile={canManage ? setEditingFile : undefined}
                        onDeleteFile={canManage ? removeFile : undefined}
                      />
                    </div>
                  </div>
                );
              })}
              {pagedItems.length === 0 && !browserQuery.isLoading ? (
                <div className="col-span-full py-10">
                  <Empty className="mx-auto max-w-md">
                    <EmptyMedia
                      variant="icon"
                      className="bg-muted text-muted-foreground"
                    >
                      <Search className="size-5" />
                    </EmptyMedia>
                    <EmptyHeader>
                      <EmptyTitle>{t("No data")}</EmptyTitle>
                      <EmptyDescription>
                        {browserQuery.isError && browserQuery.data === undefined
                          ? t("Failed to load the list. Try again later.")
                          : isSearchingFiles
                            ? t("No files match the current filters")
                            : t("This folder is empty")}
                      </EmptyDescription>
                    </EmptyHeader>
                    {canArrange && canPaste ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void pasteClipboard()}
                      >
                        {t("Paste")}</Button>
                    ) : null}
                  </Empty>
                </div>
              ) : null}
            </div>
          ) : (
            <>
              <AppDataView<Record<string, never>, FileSystemItem>
                table={{
                  data: pagedItems,
                  columns,
                  getRowId: (item) => item.id,
                  emptyMessage: isSearchingFiles
                    ? "No files match the current filters"
                    : "This folder is empty",
                  isLoading: browserQuery.isLoading,
                  isError: browserQuery.isError && browserQuery.data === undefined,
                  errorMessage: "Failed to load the list. Try again later.",
                  enableRowSelection:
                    isManageMode || canManage
                      ? () => true
                      : (row) => row.type === "file",
                  rowSelection,
                  onRowSelectionChange: handleRowSelectionChange,
                  rowClassName: (item) =>
                    isCutStorageItem(clipboard, activeMountKey, item)
                      ? cutItemRowClassName
                      : undefined,
                  columnVisibility,
                  onColumnVisibilityChange: setColumnVisibility,
                  columnOrder,
                  onColumnOrderChange: setColumnOrder,
                }}
                pagination={{
                  total: totalItemCount,
                  selectedCount: selectedItems.length,
                  page: currentPage,
                  totalPages,
                  pageSize,
                  pageSizeOptions,
                  selection: batchSelection,
                  onPageChange: showPage,
                  onPageSizeChange: showPageSize,
                }}
              />
            </>
          )}
        </div>
      </div>

      {viewMode === "grid" ? (
        <AppDataPagination
          total={totalItemCount}
          selectedCount={selectedItems.length}
          page={currentPage}
          totalPages={totalPages}
          pageSize={pageSize}
          pageSizeOptions={pageSizeOptions}
          selection={batchSelection}
          onPageChange={showPage}
          onPageSizeChange={showPageSize}
        />
      ) : null}

      {footer}

      {canUpload ? (
        <FileUploadDialog
          open={uploadDialogOpen}
          onOpenChange={setUploadDialogOpen}
          folderId={selectedFolderId}
          folderPath={selectedFolderPath}
          mountKey={activeMountKey}
          createUploadTicket={resolveUploadTicket}
          resolveDeliveryPathPrefix={resolveDeliveryPathPrefix}
          deliveryPathConflict={activeDeliveryPathConflict}
          onSuccess={async () => {
            await refreshBrowser();
          }}
        />
      ) : null}

      {canManage && folderEditor ? (
        <FolderEditorDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setFolderEditor(undefined);
          }}
          mode={folderEditor.mode}
          defaultValues={folderEditorDefaultValues}
          parentPath={
            folderEditor.mode === "create" ? selectedFolderPath : undefined
          }
          targetPath={
            folderEditor.mode === "edit" ? folderEditor.folder.path : undefined
          }
          isPending={
            createFolderMutation.isPending || updateFolderMutation.isPending
          }
          onSubmit={(values) => {
            if (folderEditor.mode === "edit") {
              updateFolderMutation.mutate({
                folderId: folderEditor.folder.id,
                name: values.name.trim(),
              });
              return;
            }
            createFolderMutation.mutate({
              name: values.name.trim(),
              parentId: selectedFolderId ?? undefined,
            });
          }}
        />
      ) : null}

      {canManage && editingFile ? (
        <FileEditorDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setEditingFile(undefined);
          }}
          defaultValues={{
            deliveryPath: editingFile.deliveryPath,
            visibility: editingFile.visibility,
          }}
          isPending={updateFileMutation.isPending}
          onSubmit={(values) => {
            updateFileMutation.mutate({ file: editingFile, values });
          }}
        />
      ) : null}

      <FilePreviewLightbox
        files={previewLightboxFiles}
        initialIndex={previewIndex}
        open={previewIndex >= 0}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPreviewIndex(-1);
            setLightboxPreviewResult({ status: "idle" });
          }
        }}
        onIndexChange={setPreviewIndex}
        mediaPreview={mediaPreview}
        nonMediaPreview={lightboxPreview}
      />
    </div>
  );
}
