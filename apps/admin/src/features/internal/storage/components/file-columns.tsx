import { MoreHorizontal } from "lucide-react";

import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { formatBytes } from "@admin/common/utils/format";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  formatDateTime,
  getManagedFileDisplayName,
  getVisibilityMeta,
  isPreviewableFile,
  type FileFolderNode,
  type FileItem,
} from "../lib/files";
import { FileVisual, FolderVisual } from "@admin/common/form/upload";
import { t } from "@admin/common/i18n";

export type FileSystemItem =
  | { type: "folder"; id: string; node: FileFolderNode }
  | { type: "file"; id: string; node: FileItem };

type FileColumnsOptions = {
  canDelete?: boolean;
  canUpdateFile?: boolean;
  canUpdateFolder?: boolean;
  deletingFileId?: string | null;
  deletingFolderId?: string | null;
  downloadingFileId?: string | null;
  getFileVisualUrl?: (file: FileItem) => string | undefined;
  onPreview?: (file: FileItem) => void;
  onViewDetails?: (file: FileItem) => void;
  onEditFile?: (file: FileItem) => void;
  onEditFolder?: (folder: FileFolderNode) => void;
  onDownload?: (file: FileItem) => void;
  onDeleteFile?: (file: FileItem) => void;
  onDeleteFolder?: (folder: FileFolderNode) => void;
  onNavigateFolder?: (folder: FileFolderNode) => void;
};

export function createFileColumns({
  canDelete,
  canUpdateFile,
  canUpdateFolder,
  deletingFileId,
  deletingFolderId,
  downloadingFileId,
  getFileVisualUrl,
  onPreview,
  onViewDetails,
  onEditFile,
  onEditFolder,
  onDownload,
  onDeleteFile,
  onDeleteFolder,
  onNavigateFolder,
}: FileColumnsOptions): AppTableColumnDef<FileSystemItem>[] {
  return [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Name")} />
      ),
      size: 500,
      meta: {
        label: "Name",
      },
      cell: ({ row }) => {
        const item = row.original;

        if (item.type === "folder") {
          return (
            <button
              type="button"
              className="flex items-center gap-3 text-left hover:underline"
              onClick={() => onNavigateFolder?.(item.node)}
            >
              <div className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/30">
                <FolderVisual className="size-5" />
              </div>
              <div className="font-medium break-all whitespace-normal min-w-0">
                {item.node.name}
              </div>
            </button>
          );
        }

        const file = item.node;
        const displayName = getManagedFileDisplayName(file);
        return (
          <button
            type="button"
            className="flex items-center gap-3 text-left hover:underline"
            onClick={() => onViewDetails?.(file)}
          >
            <div className="relative size-10 shrink-0 overflow-hidden rounded-md border bg-muted/30">
              <FileVisual
                mimeType={file.mimeType}
                url={getFileVisualUrl?.(file)}
                name={displayName}
                iconClassName="size-5 text-muted-foreground"
                sizes="40px"
              />
            </div>
            <div className="font-medium break-all whitespace-normal min-w-0">
              {displayName}
            </div>
          </button>
        );
      },
    },
    {
      id: "size",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Size")} />
      ),
      size: 60,
      meta: {
        label: "Size",
      },
      cell: ({ row }) => {
        const item = row.original;
        if (item.type === "folder") {
          return <span className="text-muted-foreground">-</span>;
        }
        return formatBytes(item.node.sizeBytes);
      },
    },
    {
      id: "visibility",
      header: ({ column }) => (
        <AppTableColumnHeader column={column} title={t("Visibility")} />
      ),
      size: 60,
      meta: {
        label: "Visibility",
      },
      cell: ({ row }) => {
        const item = row.original;
        if (item.type === "folder") {
          return <span className="text-muted-foreground">-</span>;
        }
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
      meta: {
        label: "Updated at",
      },
      cell: ({ row }) => {
        const item = row.original;
        return formatDateTime(item.node.updatedAt);
      },
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      size: 60,
      meta: {
        label: "Actions",
      },
      cell: ({ row }) => {
        const item = row.original;

        if (item.type === "folder") {
          const folder = item.node;
          const isDeleting = deletingFolderId === folder.id;

          return (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="h-8 w-8 p-0">
                  <span className="sr-only">{t("Open folder actions")}</span>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
                {onNavigateFolder ? (
                  <DropdownMenuItem onClick={() => onNavigateFolder(folder)}>
                    {t("Open")}</DropdownMenuItem>
                ) : null}
                {canUpdateFolder && onEditFolder ? (
                  <DropdownMenuItem onClick={() => onEditFolder(folder)}>
                    {t("Edit")}</DropdownMenuItem>
                ) : null}
                {canDelete && onDeleteFolder ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => onDeleteFolder(folder)}
                    disabled={isDeleting}
                  >
                    {isDeleting ? t("Deleting...") : t("Delete")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          );
        }

        const file = item.node;
        const isDownloading = downloadingFileId === file.id;
        const isDeleting = deletingFileId === file.id;

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <span className="sr-only">{t("Open file actions")}</span>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              {isPreviewableFile(file) && onPreview ? (
                <DropdownMenuItem onClick={() => onPreview(file)}>
                  {t("Preview")}</DropdownMenuItem>
              ) : null}
              {onViewDetails ? (
                <DropdownMenuItem onClick={() => onViewDetails(file)}>
                  {t("Details")}</DropdownMenuItem>
              ) : null}
              {canUpdateFile && onEditFile ? (
                <DropdownMenuItem onClick={() => onEditFile(file)}>
                  {t("Edit")}</DropdownMenuItem>
              ) : null}
              {onDownload ? (
                <DropdownMenuItem
                  onClick={() => onDownload(file)}
                  disabled={isDownloading}
                >
                  {isDownloading ? t("Downloading...") : t("Download")}
                </DropdownMenuItem>
              ) : null}
              {canDelete && onDeleteFile ? (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onDeleteFile(file)}
                  disabled={isDeleting}
                >
                  {isDeleting ? t("Deleting...") : t("Delete")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];
}
