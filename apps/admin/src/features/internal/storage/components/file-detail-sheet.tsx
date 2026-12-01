import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import { SheetView } from "@admin/common/ui/sheet-view";
import { Loader2, Download, FilePenLine } from "lucide-react";
import { FileVisual } from "@admin/common/form/upload";
import { formatBytes } from "@admin/common/utils/format";
import {
  getManagedFileDisplayName,
  formatDateTime,
  getManagedFolderLabel,
  getVisibilityMeta,
  isPreviewableFile,
  type FileItem,
} from "../lib/files";
import { cn } from "@admin/common/utils/style";
import { t } from "@admin/common/i18n";

function DetailField({
  label,
  value,
  className,
}: {
  label: string;
  value: string | null | undefined;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1", className)}>
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="break-all text-sm">
        {value && value.length > 0 ? value : t("Not provided")}
      </div>
    </div>
  );
}

interface FileDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  file: FileItem | null;
  isLoading: boolean;
  canUpdateFile: boolean;
  downloadingFileId: string | null;
  onDownload: (file: FileItem) => void;
  onEdit: (file: FileItem) => void;
  onPreview: (file: FileItem) => void;
}

export function FileDetailSheet({
  open,
  onOpenChange,
  file,
  isLoading,
  canUpdateFile,
  downloadingFileId,
  onDownload,
  onEdit,
  onPreview,
}: FileDetailSheetProps) {
  const visibilityMeta = file ? getVisibilityMeta(file.visibility) : null;
  const canPreview = file ? isPreviewableFile(file) : false;
  const displayName = file ? getManagedFileDisplayName(file) : null;

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={t("File details")}
      description={t("View detailed file information.")}
      isLoading={isLoading}
    >
      {file && (
        <div className="space-y-4">
          <Card className="rounded-md">
            <CardHeader className="flex flex-row items-start justify-between space-y-0">
              <div className="space-y-1">
                <CardTitle className="text-base">{t("Preview")}</CardTitle>
                <CardDescription>
                  {t("Open supported files in the preview or download them.")}</CardDescription>
              </div>
              <div className="flex flex-row gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onDownload(file)}
                  disabled={downloadingFileId === file.id}
                >
                  {downloadingFileId === file.id ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Download className="size-4" />
                  )}
                </Button>
                {canUpdateFile ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onEdit(file)}
                  >
                    <FilePenLine className="size-4" />
                  </Button>
                ) : null}
              </div>
            </CardHeader>
            <CardContent>
              <button
                type="button"
                className={cn(
                  "flex w-full flex-col items-center justify-center gap-4 rounded-lg border border-dashed bg-muted/20 px-6 py-8 text-center transition-colors",
                  canPreview
                    ? "hover:border-primary/40 hover:bg-accent/40"
                    : "cursor-default opacity-80",
                )}
                onClick={canPreview ? () => onPreview(file) : undefined}
                disabled={!canPreview}
              >
                <div className="relative flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-sm">
                  <FileVisual
                    mimeType={file.mimeType}
                    url={file.url}
                    name={displayName ?? file.originalName}
                    iconClassName="size-12 text-muted-foreground"
                    sizes="160px"
                  />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-medium">
                    {canPreview
                      ? t("Select the thumbnail to open the preview")
                      : t("This file cannot be previewed")}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {canPreview
                      ? t("Images, video, audio, PDF, and text files are supported.")
                      : t("Download the original file to view it.")}
                  </div>
                </div>
              </button>
            </CardContent>
          </Card>

          <Card className="rounded-md">
            <CardHeader>
              <CardTitle className="text-base">{t("File information")}</CardTitle>
              <CardDescription>
                {t("Core details for the current file.")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4">
                <div className="space-y-1">
                  <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("Visibility")}</div>
                  <Badge
                    variant={visibilityMeta?.variant ?? "outline"}
                    className="w-fit"
                  >
                    {visibilityMeta ? t(visibilityMeta.label) : t("Unknown")}
                  </Badge>
                </div>
                <DetailField label={t("Delivery path")} value={file.deliveryPath} />

                <DetailField label={t("MIME type")} value={file.mimeType} />
                <DetailField label={t("Size")} value={formatBytes(file.sizeBytes)} />
                <DetailField
                  label={t("Extension")}
                  value={file.extension ?? t("Unknown")}
                />
                <DetailField label={t("Mount")} value={file.storageDriver} />
                <DetailField
                  label={t("Mount directory")}
                  value={getManagedFolderLabel(file.folderPath)}
                />
                <DetailField label={t("File ID")} value={file.id} />
                <DetailField label={t("Public URL")} value={file.url} />
              </div>
              <div className="grid gap-4">
                <DetailField
                  label={t("Created at")}
                  value={formatDateTime(file.createdAt)}
                />
                <DetailField
                  label={t("Updated at")}
                  value={formatDateTime(file.updatedAt)}
                />
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </SheetView>
  );
}
