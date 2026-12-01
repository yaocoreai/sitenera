import { useCallback, useMemo, useState } from "react";
import { useDropzone } from "react-dropzone";
import { FileIcon, UploadCloud, X } from "lucide-react";
import { toast } from "sonner";

import { uploadManagedFile } from "../lib/files-api";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { formatBytes } from "@admin/common/utils/format";
import { Progress } from "@admin/common/ui/progress";
import {
  getManagedFolderLabel,
  type FileItem,
  toErrorMessage,
} from "../lib/files";
import { cn } from "@admin/common/utils/style";
import { t } from "@admin/common/i18n";

type UploadFileItem = {
  id: string;
  file: File;
  progress: number;
  status: "pending" | "uploading" | "success" | "error";
  errorMessage?: string;
  uploadedFile?: FileItem;
};

const FILE_UPLOAD_CONCURRENCY = 1;

type FileUploadDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folderId: string | null;
  folderPath: string | null;
  mountKey?: string;
  createUploadTicket?: (file: File) => Promise<string>;
  deliveryPathPrefix?: string;
  deliveryPathConflict?: "error" | "random-suffix";
  resolveDeliveryPathPrefix?: (file: File) => string | undefined;
  onSuccess: (allSucceeded: boolean) => void;
  onUploaded?: (file: FileItem) => void | Promise<void>;
  uploadFile?: (
    file: File,
    onProgress: (progress: number) => void,
  ) => Promise<unknown>;
  description?: string;
};

export function FileUploadDialog({
  open,
  onOpenChange,
  folderId: _folderId,
  folderPath,
  mountKey,
  createUploadTicket,
  deliveryPathPrefix,
  deliveryPathConflict,
  resolveDeliveryPathPrefix,
  onSuccess,
  onUploaded,
  uploadFile,
  description,
}: FileUploadDialogProps) {
  void _folderId;
  const [items, setItems] = useState<UploadFileItem[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadBatchProgress, setUploadBatchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const orderedItems = useMemo(
    () =>
      [...items].sort(
        (left, right) =>
          getUploadItemOrder(left.status) - getUploadItemOrder(right.status),
      ),
    [items],
  );

  const onDrop = useCallback((acceptedFiles: File[]) => {
    setItems((current) => {
      const newItems = acceptedFiles.map((file) => ({
        id: Math.random().toString(36).substring(7),
        file,
        progress: 0,
        status: "pending" as const,
      }));
      return [...current, ...newItems];
    });
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    disabled: isUploading,
  });

  const handleRemove = (id: string) => {
    if (isUploading) return;
    setItems((current) => current.filter((item) => item.id !== id));
  };

  const handleUpload = async () => {
    const pendingItems = items.filter(
      (item) => item.status === "pending" || item.status === "error",
    );
    if (pendingItems.length === 0) return;

    setIsUploading(true);
    setUploadBatchProgress({
      current: 1,
      total: pendingItems.length,
    });
    let allSuccess = true;
    let successCount = 0;

    const pool = new Set<Promise<void>>();

    for (const [index, item] of pendingItems.entries()) {
      setUploadBatchProgress({
        current: index + 1,
        total: pendingItems.length,
      });
      const uploadPromise = (async () => {
        setItems((current) =>
          current.map((i) =>
            i.id === item.id ? { ...i, status: "uploading", progress: 0 } : i,
          ),
        );

        try {
          const { file } = item;
          const onProgress = (progress: number) => {
            setItems((current) =>
              current.map((i) => (i.id === item.id ? { ...i, progress } : i)),
            );
          };
          if (uploadFile) {
            await uploadFile(file, onProgress);
          } else {
            const uploaded = item.uploadedFile ?? await uploadManagedFile(
              {
                mountKey,
                directory: folderPath ?? undefined,
                deliveryPathPrefix:
                  resolveDeliveryPathPrefix?.(file) ?? deliveryPathPrefix,
                deliveryPathConflict,
                file,
                visibility: "public",
              },
              { onProgress, uploadTicket: await createUploadTicket?.(file) },
            );
            if (onUploaded && !item.uploadedFile) {
              setItems((current) => current.map((entry) =>
                entry.id === item.id ? { ...entry, uploadedFile: uploaded } : entry,
              ));
            }
            await onUploaded?.(uploaded);
          }

          setItems((current) =>
            current.map((i) =>
              i.id === item.id ? { ...i, status: "success", progress: 100 } : i,
            ),
          );
          successCount += 1;
        } catch (error) {
          allSuccess = false;
          setItems((current) =>
            current.map((i) =>
              i.id === item.id
                ? {
                    ...i,
                    status: "error",
                    errorMessage: toErrorMessage(error, "Upload failed"),
                  }
                : i,
            ),
          );
        }
      })();

      pool.add(uploadPromise);
      uploadPromise.finally(() => pool.delete(uploadPromise));

      if (pool.size >= FILE_UPLOAD_CONCURRENCY) {
        await Promise.race(pool);
      }
    }

    await Promise.all(pool);

    setIsUploading(false);
    setUploadBatchProgress(null);

    if (allSuccess && pendingItems.length > 0) {
      toast.success(
        successCount === 1
          ? t("Uploaded {name}", { name: pendingItems[0].file.name })
          : t("Uploaded {successCount} files", { successCount: successCount }),
      );
      onSuccess(true);
    } else if (successCount > 0) {
      toast.success(t("Uploaded {successCount} files; some uploads failed", { successCount: successCount }));
      onSuccess(false);
    }
  };

  const handleClose = () => {
    if (isUploading) return;
    setItems([]);
    onOpenChange(false);
  };

  const targetFolderLabel = getManagedFolderLabel(folderPath);

  return (
    <PageDialog
      open={open}
      agentClose={{ blocked: () => isUploading ? "form_busy"
        : items.some((item) => item.status === "pending" || item.status === "error") ? "unsaved_form_draft" : undefined }}
      onOpenChange={(isOpen) => {
        if (!isOpen) handleClose();
      }}
      title={t("Upload files")}
      description={
        description ??
        t("Uploading to {targetFolderLabel}. Original file names will be preserved.", { targetFolderLabel: targetFolderLabel })
      }
      className="w-[calc(100%-2rem)] max-w-[400px] sm:max-w-[400px]"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={handleClose}
            disabled={isUploading}
          >
            {t("Cancel")}</Button>
          <Button
            type="button"
            onClick={handleUpload}
            disabled={isUploading || items.length === 0}
          >
            {isUploading && uploadBatchProgress
              ? t("Uploading ({current}/{total})", { current: uploadBatchProgress.current, total: uploadBatchProgress.total })
              : t("Start upload")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div
          {...getRootProps()}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-10 text-center transition-colors",
            isDragActive
              ? "border-primary bg-primary/5"
              : "border-muted-foreground/25 hover:bg-muted/50",
            isUploading && "pointer-events-none opacity-50",
          )}
        >
          <input {...getInputProps()} />
          <UploadCloud className="mb-4 size-10 text-muted-foreground" />
          <div className="text-sm font-medium">
            {isDragActive ? t("Drop to add files") : t("Click or drag files here")}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {t("Multiple files can be uploaded together")}</div>
        </div>

        {items.length > 0 ? (
          <div className="flex flex-col gap-2">
            {orderedItems.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-sm"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex flex-1 items-start gap-3 overflow-hidden">
                    <FileIcon className="size-8 shrink-0 text-muted-foreground" />
                    <div className="flex flex-1 flex-col overflow-hidden">
                      <div
                        className="truncate text-sm font-medium"
                        title={item.file.name}
                      >
                        {item.file.name}
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {formatBytes(item.file.size)}
                      </span>
                    </div>
                  </div>
                  {!isUploading && item.status === "pending" && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      onClick={() => handleRemove(item.id)}
                    >
                      <X className="size-4" />
                    </Button>
                  )}
                  {item.status === "success" && (
                    <span className="shrink-0 text-xs font-medium text-green-600 dark:text-green-500">
                      {t("Upload complete")}</span>
                  )}
                  {item.status === "error" && (
                    <span className="shrink-0 text-xs font-medium text-destructive">
                      {t("Upload failed")}</span>
                  )}
                </div>

                {(item.status === "uploading" ||
                  item.status === "success" ||
                  item.status === "error") && (
                  <div className="space-y-1">
                    <Progress
                      value={item.progress}
                      className={cn(
                        "h-2",
                        item.status === "error" && "[&>div]:bg-destructive",
                        item.status === "success" &&
                          "[&>div]:bg-green-600 dark:[&>div]:bg-green-500",
                      )}
                    />
                    {item.status === "error" && item.errorMessage && (
                      <div className="text-xs text-destructive">
                        {t(item.errorMessage)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </PageDialog>
  );
}

function getUploadItemOrder(status: UploadFileItem["status"]) {
  if (status === "error") {
    return 0;
  }

  return 1;
}
