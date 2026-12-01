import { type ChangeEvent, useRef, useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import { Plus, X, Eye, Download } from 'lucide-react';

import { getBooleanProp, getNumberProp, getStringProp } from '@admin/common/form/form-control-utils';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { Button } from '@admin/common/ui/button';
import { cn } from '@admin/common/utils/style';
import { FilePreviewLightbox } from './file-preview-lightbox';
import { FileVisual } from './file-visual';
import { formatBytes } from '@admin/common/utils/format';
import { mimeTypeEssence } from '@admin/common/utils/mime';
import type { PreviewFileValue } from './file-preview-lightbox';
import { t } from '@admin/common/i18n';

function isMediaPreviewType(mimeType: string | undefined) {
  if (!mimeType) return false;
  const type = mimeTypeEssence(mimeType);
  return (
    type.startsWith('image/') ||
    type.startsWith('video/') ||
    type.startsWith('audio/')
  );
}

export interface UploadFileValue extends PreviewFileValue {
  file?: File;
  size?: number;
}

function buildUploadFileId(file: File, index: number) {
  return `${file.name}-${file.lastModified}-${index}`;
}

export default function FormUploadControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  
  const accept = getStringProp(fieldSchema.props, 'accept');
  const maxFiles = getNumberProp(fieldSchema.props, 'maxFiles') ?? 0; // 0 means unlimited
  const multiple = getBooleanProp(fieldSchema.props, 'multiple') ?? false;
  const mode = getStringProp(fieldSchema.props, 'mode') ?? 'files'; // 'files' or 'cards'
  
  const inputRef = useRef<HTMLInputElement>(null);
  const [previewIndex, setPreviewIndex] = useState<number>(-1);

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const isSingle = !multiple;
        const rawValue = field.value;
        const value: UploadFileValue[] = Array.isArray(rawValue) 
          ? rawValue 
          : (rawValue ? [rawValue as UploadFileValue] : []);

        const isLimitReached = maxFiles > 0 && value.length >= maxFiles;

        const triggerChange = (newValue: UploadFileValue[]) => {
          if (isSingle) {
            field.onChange(newValue.length > 0 ? newValue[0] : null);
          } else {
            field.onChange(newValue);
          }
        };

        const handleFilesChange = (event: ChangeEvent<HTMLInputElement>) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length === 0) return;

          const newFiles = files.map((file, index) => ({
            id: buildUploadFileId(file, index),
            file,
            url: URL.createObjectURL(file),
            name: file.name,
            size: file.size,
            type: file.type,
          }));

          let updatedValue = [...value, ...newFiles];
          if (maxFiles > 0 && updatedValue.length > maxFiles) {
            updatedValue = updatedValue.slice(0, maxFiles);
          }
          
          triggerChange(updatedValue);
          
          if (inputRef.current) {
            inputRef.current.value = '';
          }
        };

        const handleRemove = (index: number) => {
          const newValue = [...value];
          const removed = newValue.splice(index, 1)[0];
          if (removed?.url && removed.file) {
            URL.revokeObjectURL(removed.url);
          }
          triggerChange(newValue);
        };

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
                <div className={cn(
                  mode === 'cards' ? "flex flex-wrap gap-2" : "flex flex-col gap-2"
                )}>
                  {value.map((file, index) => (
                    mode === 'cards' ? (
                      <div key={file.id || index} className="flex flex-col gap-1 w-24 sm:w-28 min-w-0">
                        <div className="relative flex flex-col items-center justify-center w-24 h-24 sm:w-28 sm:h-28 border rounded-md bg-muted/30 overflow-hidden group shrink-0">
                          <div className="absolute inset-0 flex flex-col items-center justify-center text-center w-full h-full pointer-events-none">
                            <FileVisual
                              mimeType={file.type ?? ''}
                              url={file.url}
                              name={file.name}
                              iconClassName="h-8 w-8 text-muted-foreground"
                              sizes='(max-width: 640px) 96px, 112px'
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
                                  if (isMediaPreviewType(file.type)) {
                                    setPreviewIndex(index);
                                  } else {
                                    window.open(file.url, '_blank');
                                  }
                                }}
                              >
                                {isMediaPreviewType(file.type) ? (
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
                            className="text-xs text-center px-1 truncate w-full block" 
                            title={file.name}
                          >
                            {file.name}
                          </p>
                          <p className="text-[10px] text-center text-muted-foreground truncate px-1 w-full block">
                            {formatBytes(file.size ?? 0)} • {file.name?.split('.').pop()?.toUpperCase() ?? t("Unknown")}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div key={file.id || index} className="flex items-center justify-between p-3 border rounded-md bg-background group w-full min-w-0">
                        <div className="flex flex-1 items-center gap-3 overflow-hidden mr-2 min-w-0">
                          <div className="shrink-0">
                            <div className="w-10 h-10 rounded-sm border overflow-hidden bg-muted/50 flex items-center justify-center relative">
                              <FileVisual
                                mimeType={file.type ?? ''}
                                url={file.url}
                                name={file.name}
                                sizes="40px"
                                iconClassName="h-5 w-5 text-muted-foreground"
                              />
                            </div>
                          </div>
                          <div className="flex flex-col flex-1 overflow-hidden min-w-0">
                            <p className="text-sm font-medium truncate w-full block" title={file.name}>
                              {file.name}
                            </p>
                            <p className="text-xs text-muted-foreground truncate w-full block">
                              {formatBytes(file.size ?? 0)} • {file.name?.split('.').pop()?.toUpperCase() ?? t("Unknown")}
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
                                if (isMediaPreviewType(file.type)) {
                                  setPreviewIndex(index);
                                } else {
                                  window.open(file.url, '_blank');
                                }
                              }}
                            >
                              {isMediaPreviewType(file.type) ? (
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
                    )
                  ))}

                  {(!isSingle && !isLimitReached || isSingle && value.length === 0) && (
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(
                        "w-full sm:w-auto shrink-0",
                        mode === 'cards' && "h-24 w-24 sm:h-28 sm:w-28 flex-col gap-1"
                      )}
                      disabled={disabled}
                      onClick={() => !disabled && inputRef.current?.click()}
                    >
                      <Plus 
                        className={cn("text-foreground", mode === 'cards' ? "size-6" : "size-4")} 
                        strokeWidth={mode === 'cards' ? 2 : 3} 
                      />
                      <span>{t("Upload files")}</span>
                    </Button>
                  )}
                  
                  <input
                    type="file"
                    ref={inputRef}
                    className="hidden"
                    accept={accept}
                    multiple={maxFiles !== 1 && multiple}
                    disabled={disabled}
                    onChange={handleFilesChange}
                  />
                </div>

                <FilePreviewLightbox 
                  files={value} 
                  initialIndex={previewIndex} 
                  open={previewIndex >= 0} 
                  onOpenChange={(open) => {
                    if (!open) {
                      setPreviewIndex(-1);
                    }
                  }} 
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

export { FilePreviewLightbox } from './file-preview-lightbox';
export type {
  FilePreviewContentState,
  PreviewFileValue,
} from './file-preview-lightbox';
export { FileVisual, FolderVisual } from './file-visual';
