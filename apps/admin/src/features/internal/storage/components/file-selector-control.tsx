import { useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext, useWatch } from "react-hook-form";
import { Plus, Eye, X, Download } from "lucide-react";

import {
  getBooleanProp,
  getStringProp,
} from "@admin/common/form/form-control-utils";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from "@admin/common/ui/form";
import { Button } from "@admin/common/ui/button";
import { FileSelectorSheet } from "./file-selector-sheet";
import type { FileItem } from "../lib/files";
import { formatBytes } from "@admin/common/utils/format";
import { getManagedFileDisplayName } from "../lib/files";
import { cn } from "@admin/common/utils/style";
import { FilePreviewLightbox, FileVisual } from "@admin/common/form/upload";
import { useFilePreview } from "../hooks/use-file-preview";
import { isPreviewableFile } from "../lib/files";
import { t } from "@admin/common/i18n";

export function FormFileSelectorControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const multiple = getBooleanProp(fieldSchema.props, "multiple") ?? false;
  const mode = getStringProp(fieldSchema.props, "mode") ?? "files"; // 'files' or 'cards'
  const visibilityProp = getStringProp(fieldSchema.props, "visibility");
  const visibility =
    visibilityProp === "public" || visibilityProp === "private"
      ? visibilityProp
      : "all";
  const allowManage = getBooleanProp(fieldSchema.props, "allowManage") ?? true;
  const mountKey = getStringProp(fieldSchema.props, "mountKey");
  const deliveryPathConflictProp = getStringProp(
    fieldSchema.props,
    "deliveryPathConflict",
  );
  const deliveryPathConflict =
    deliveryPathConflictProp === "error" ||
    deliveryPathConflictProp === "random-suffix"
      ? deliveryPathConflictProp
      : undefined;
  const createUploadTicket = readCreateUploadTicket(fieldSchema.props);
  const resolveDeliveryPathPrefix = readResolveDeliveryPathPrefix(
    fieldSchema.props,
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number>(-1);

  const rawValue = useWatch({
    control,
    name: boundFieldSchema.name,
  });
  const value: FileItem[] = Array.isArray(rawValue)
    ? rawValue
    : rawValue
      ? [rawValue as FileItem]
      : [];

  const previewFile = previewIndex >= 0 ? (value[previewIndex] ?? null) : null;
  const { lightboxPreview, mediaPreview, setLightboxPreviewResult } =
    useFilePreview(previewFile);

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const triggerChange = (newValue: FileItem[]) => {
          if (!multiple) {
            field.onChange(newValue.length > 0 ? newValue[0] : null);
          } else {
            field.onChange(newValue);
          }
        };

        const handleRemove = (index: number) => {
          const newValue = [...value];
          newValue.splice(index, 1);
          triggerChange(newValue);
        };

        const previewFiles = value.map((f) => ({
          id: f.id,
          url: f.url,
          name: f.originalName,
          type: f.mimeType ?? "application/octet-stream",
        }));

        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <FormControl>
                <div className="space-y-3 w-full min-w-0">
                <div
                  className={cn(
                    mode === "cards"
                      ? "flex flex-wrap gap-2"
                      : "flex flex-col gap-2",
                  )}
                >
                  {value.map((file, index) => {
                    const displayName = getManagedFileDisplayName(file);
                    return mode === "cards" ? (
                      <div
                        key={file.id || index}
                        className="flex flex-col gap-1 w-24 sm:w-28 min-w-0"
                      >
                        <div className="relative flex flex-col items-center justify-center w-24 h-24 sm:w-28 sm:h-28 border rounded-md bg-muted/30 overflow-hidden group shrink-0">
                          <div className="absolute inset-0 flex flex-col items-center justify-center text-center w-full h-full pointer-events-none">
                            <FileVisual
                              mimeType={file.mimeType ?? ""}
                              url={file.url}
                              name={displayName}
                              iconClassName="h-8 w-8 text-muted-foreground"
                              sizes="(max-width: 640px) 96px, 112px"
                            />
                          </div>

                          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                            {file.url && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-white hover:text-white hover:bg-white/20"
                                onClick={() => {
                                  if (isPreviewableFile(file)) {
                                    setPreviewIndex(index);
                                  } else {
                                    window.open(file.url, "_blank");
                                  }
                                }}
                              >
                                {isPreviewableFile(file) ? (
                                  <Eye className="h-4 w-4" />
                                ) : (
                                  <Download className="h-4 w-4" />
                                )}
                              </Button>
                            )}
                            {!disabled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-white hover:text-destructive hover:bg-white/20"
                                onClick={() => handleRemove(index)}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-col min-w-0 w-full overflow-hidden">
                          <p
                            className="text-xs text-center px-1 truncate"
                            title={displayName}
                          >
                            {displayName}
                          </p>
                          <p className="text-[10px] text-center text-muted-foreground truncate px-1">
                            {formatBytes(file.sizeBytes)} •{" "}
                            {file.extension?.replace(/^./, "")?.toUpperCase() ??
                              t("Unknown")}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div
                        key={file.id || index}
                        className="flex items-center justify-between p-3 border rounded-md bg-background group w-full min-w-0"
                      >
                        <div className="flex flex-1 items-center gap-3 overflow-hidden mr-2 min-w-0">
                          <div className="shrink-0">
                            <div className="w-10 h-10 rounded-sm border overflow-hidden bg-muted/50 flex items-center justify-center relative">
                              <FileVisual
                                mimeType={file.mimeType ?? ""}
                                url={file.url}
                                name={displayName}
                                sizes="40px"
                                iconClassName="h-5 w-5 text-muted-foreground"
                              />
                            </div>
                          </div>
                          <div className="flex flex-col flex-1 overflow-hidden min-w-0">
                            <p
                              className="text-sm font-medium truncate"
                              title={displayName}
                            >
                              {displayName}
                            </p>
                            <p className="text-xs text-muted-foreground truncate">
                              {formatBytes(file.sizeBytes)} •{" "}
                              {file.extension
                                ?.replace(/^./, "")
                                ?.toUpperCase() ?? t("Unknown")}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center cursor-pointer shrink-0">
                          {file.url && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-foreground"
                              onClick={() => {
                                if (isPreviewableFile(file)) {
                                  setPreviewIndex(index);
                                } else {
                                  window.open(file.url, "_blank");
                                }
                              }}
                            >
                              {isPreviewableFile(file) ? (
                                <Eye className="h-4 w-4" />
                              ) : (
                                <Download className="h-4 w-4" />
                              )}
                            </Button>
                          )}
                          {!disabled && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              onClick={() => handleRemove(index)}
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {((!multiple && value.length === 0) || multiple) && (
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(
                        "w-full sm:w-auto shrink-0",
                        mode === "cards" &&
                          "h-24 w-24 sm:h-28 sm:w-28 flex-col gap-1",
                      )}
                      disabled={disabled}
                      onClick={() => setSheetOpen(true)}
                    >
                      <Plus
                        className={cn(
                          "text-foreground",
                          mode === "cards" ? "size-6" : "size-4",
                        )}
                        strokeWidth={mode === "cards" ? 2 : 3}
                      />
                      <span>{t("Select files")}</span>
                    </Button>
                  )}
                </div>

                <FileSelectorSheet
                  open={sheetOpen}
                  onOpenChange={setSheetOpen}
                  multiple={multiple}
                  allowManage={allowManage}
                  visibility={visibility}
                  mountKey={mountKey}
                  createUploadTicket={createUploadTicket}
                  resolveDeliveryPathPrefix={resolveDeliveryPathPrefix}
                  deliveryPathConflict={deliveryPathConflict}
                  onSelect={(selectedFiles) => {
                    if (multiple) {
                      const existingIds = new Set(value.map((f) => f.id));
                      const newFiles = selectedFiles.filter(
                        (f) => !existingIds.has(f.id),
                      );
                      triggerChange([...value, ...newFiles]);
                    } else {
                      triggerChange(selectedFiles);
                    }
                  }}
                />

                <FilePreviewLightbox
                  files={previewFiles}
                  initialIndex={previewIndex}
                  open={previewIndex >= 0}
                  onOpenChange={(open) => {
                    if (!open) {
                      setPreviewIndex(-1);
                      setLightboxPreviewResult({ status: "idle" });
                    }
                  }}
                  onIndexChange={setPreviewIndex}
                  mediaPreview={mediaPreview}
                  nonMediaPreview={lightboxPreview}
                />
                </div>
              </FormControl>
              <FormMessage />
            </FormFieldBody>
          </FormItem>
        );
      }}
    />
  );
}

function readCreateUploadTicket(
  props: Record<string, unknown> | undefined,
): ((file: File) => Promise<string>) | undefined {
  const value = props?.createUploadTicket;
  return typeof value === "function"
    ? (value as (file: File) => Promise<string>)
    : undefined;
}

function readResolveDeliveryPathPrefix(
  props: Record<string, unknown> | undefined,
): ((file: File) => string | undefined) | undefined {
  const value = props?.resolveDeliveryPathPrefix;
  return typeof value === "function"
    ? (value as (file: File) => string | undefined)
    : undefined;
}
