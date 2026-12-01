// Shared preview surface for file-valued form controls and storage selectors.
import React, { useState, useRef, useCallback } from 'react';
import { PageDialog } from '@admin/common/shell/page-dialog';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Maximize, X } from 'lucide-react';
import { Button } from '@admin/common/ui/button';
import { mimeTypeEssence } from '@admin/common/utils/mime';
import { getFileTypeIcon } from './file-visual';
import { t } from '@admin/common/i18n';

export interface PreviewFileValue {
  id: string;
  url?: string;
  name: string;
  type: string;
}

export type FilePreviewContentState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'text'; content: string }
  | { status: 'pdf'; objectUrl: string }
  | { status: 'unsupported' }
  | { status: 'error'; message: string };

export type MediaPreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; message: string };

interface FilePreviewLightboxProps {
  files: PreviewFileValue[];
  initialIndex: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onIndexChange?: (index: number) => void;
  mediaPreview?: MediaPreviewState;
  nonMediaPreview?: FilePreviewContentState;
}

export function FilePreviewLightbox({
  files,
  initialIndex,
  open,
  onOpenChange,
  onIndexChange,
  mediaPreview,
  nonMediaPreview,
}: FilePreviewLightboxProps) {
  const [scale, setScale] = useState(1);
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const dragStart = useRef({ x: 0, y: 0 });
  const currentIndex = initialIndex >= 0 ? initialIndex : 0;
  const currentFile = files[currentIndex];

  const handleZoomIn = () => setScale(s => Math.min(s + 0.25, 5));
  const handleZoomOut = () => setScale(s => Math.max(s - 0.25, 0.25));
  const handleZoomReset = useCallback(() => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
  }, []);

  const updateIndex = useCallback((nextIndex: number) => {
    onIndexChange?.(nextIndex);
    handleZoomReset();
  }, [handleZoomReset, onIndexChange]);

  const handlePrev = useCallback(() => {
    if (files.length === 0) {
      return;
    }

    updateIndex(currentIndex > 0 ? currentIndex - 1 : files.length - 1);
  }, [currentIndex, files.length, updateIndex]);

  const handleNext = useCallback(() => {
    if (files.length === 0) {
      return;
    }

    updateIndex(currentIndex < files.length - 1 ? currentIndex + 1 : 0);
  }, [currentIndex, files.length, updateIndex]);

  if (!currentFile) return null;

  const type = mimeTypeEssence(currentFile.type);
  const isImage = type.startsWith('image/');
  const isVideo = type.startsWith('video/');
  const isAudio = type.startsWith('audio/');
  const isPdf = !isImage && !isVideo && !isAudio && type === 'application/pdf';
  const pdfUrl =
    nonMediaPreview?.status === 'pdf'
      ? nonMediaPreview.objectUrl
      : currentFile.url;

  const onMouseDown = (e: React.MouseEvent) => {
    // allow drag as long as it's an image, even if scale is 1
    if (!isImage) return;
    setIsDragging(true);
    dragStart.current = { x: e.clientX - position.x, y: e.clientY - position.y };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    setPosition({
      x: e.clientX - dragStart.current.x,
      y: e.clientY - dragStart.current.y
    });
  };

  const onMouseUp = () => {
    setIsDragging(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isImage || e.deltaY === 0) return;
    
    const delta = e.deltaY;
    const scaleMultiplier = Math.exp(-delta * 0.003);
    const nextScale = Math.min(Math.max(0.25, scale * scaleMultiplier), 5);
    
    if (nextScale !== scale) {
      const rect = e.currentTarget.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      
      setPosition(prevPos => ({
        x: cx - (cx - prevPos.x) * (nextScale / scale),
        y: cy - (cy - prevPos.y) * (nextScale / scale)
      }));
      setScale(nextScale);
    }
  };

  const onDragStart = (e: React.DragEvent) => {
    e.preventDefault();
  };

  return (
    <PageDialog
      open={open}
      onOpenChange={onOpenChange}
      layout="preview"
      showCloseButton={false}
      title={t("File preview")}
      description={t("Preview file content")}
      onKeyDown={(event) => {
        if (event.defaultPrevented || files.length <= 1 || !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)) return;
        if (event.key === 'ArrowLeft') handlePrev();
        if (event.key === 'ArrowRight') handleNext();
      }}
    >
      <div className="absolute top-4 right-4 z-50 flex flex-col gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("Close preview")}
          className="bg-black/50 text-white hover:bg-black/70 hover:text-white rounded-full border border-white/10 shadow-sm h-12 w-12"
          onClick={(e) => {
            e.stopPropagation();
            onOpenChange(false);
          }}
        >
          <X className="!w-6 !h-6" />
        </Button>

        {isImage && (
          <div className="flex flex-col gap-2">
            <Button variant="ghost" size="icon" className="bg-black/50 text-white hover:bg-black/70 hover:text-white rounded-full border border-white/10 shadow-sm h-12 w-12" onClick={handleZoomIn} title={t("Zoom in")}>
              <ZoomIn className="!w-6 !h-6" />
            </Button>
            <Button variant="ghost" size="icon" className="bg-black/50 text-white hover:bg-black/70 hover:text-white rounded-full border border-white/10 shadow-sm h-12 w-12" onClick={handleZoomOut} title={t("Zoom out")}>
              <ZoomOut className="!w-6 !h-6" />
            </Button>
            <Button variant="ghost" size="icon" className="bg-black/50 text-white hover:bg-black/70 hover:text-white rounded-full border border-white/10 shadow-sm h-12 w-12" onClick={handleZoomReset} title={t("Original scale")}>
              <Maximize className="!w-6 !h-6" />
            </Button>
          </div>
        )}
      </div>

      {files.length > 0 && (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Previous file")}
            className="absolute left-6 top-1/2 -translate-y-1/2 z-50 bg-black/50 text-white hover:bg-black/70 hover:text-white rounded-full h-12 w-12 border border-white/10 shadow-sm disabled:opacity-30 disabled:hover:bg-black/50"
            onClick={(e) => {
              e.stopPropagation();
              handlePrev();
            }}
            disabled={files.length <= 1}
          >
            <ChevronLeft className="!w-6 !h-6" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Next file")}
            className="absolute right-6 top-1/2 -translate-y-1/2 z-50 bg-black/50 text-white hover:bg-black/70 hover:text-white rounded-full h-12 w-12 border border-white/10 shadow-sm disabled:opacity-30 disabled:hover:bg-black/50"
            onClick={(e) => {
              e.stopPropagation();
              handleNext();
            }}
            disabled={files.length <= 1}
          >
            <ChevronRight className="!w-6 !h-6" />
          </Button>
        </>
      )}

      <div
        className="relative w-full h-full flex items-center justify-center overflow-hidden"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
        onWheel={handleWheel}
      >
        {(() => {
          const mediaUrl =
            currentFile.url ??
            (mediaPreview?.status === 'ready' ? mediaPreview.url : undefined);
          return (
            <>
        {isImage && mediaUrl ? (
          <img
            src={mediaUrl}
            alt={currentFile.name}
            sizes='90vw'
            referrerPolicy='no-referrer'
            onDragStart={onDragStart}
            draggable={false}
            style={{
              transform: `translate(${position.x}px, ${position.y}px) scale(${scale})`,
              cursor: isDragging ? 'grabbing' : 'grab',
              transition: isDragging ? 'none' : 'transform 0.2s ease-in-out',
            }}
            className="max-h-full max-w-full object-contain select-none"
          />
        ) : null}
        {isVideo && mediaUrl ? (
          <video
            src={mediaUrl}
            controls
            autoPlay
            className="max-w-[90vw] max-h-[90vh] rounded-md shadow-2xl bg-black"
          />
        ) : null}
        {isAudio && mediaUrl ? (
          <audio
            src={mediaUrl}
            controls
            autoPlay
            className="w-full max-w-md shadow-2xl rounded-md"
          />
        ) : null}
        {(isImage || isVideo || isAudio) && !mediaUrl ? (
          mediaPreview?.status === 'error' ? (
            <div className="w-full max-w-3xl rounded-lg border border-destructive/40 bg-background/95 px-6 py-10 text-sm text-destructive">
              {t(mediaPreview.message)}
            </div>
          ) : (
            <div className="w-full max-w-5xl rounded-lg border border-white/10 bg-black/60 px-6 py-10 text-center text-sm text-white/80">
              {t("Loading media preview...")}</div>
          )
        ) : null}
            </>
          );
        })()}
        {isPdf && nonMediaPreview?.status === 'error' ? (
          <div className="w-full max-w-3xl rounded-lg border border-destructive/40 bg-background/95 px-6 py-10 text-sm text-destructive">
            {t(nonMediaPreview.message)}
          </div>
        ) : isPdf && pdfUrl ? (
          <iframe
            title={currentFile.name}
            src={pdfUrl}
            className="h-[90vh] w-[min(96vw,1200px)] rounded-lg border border-white/10 bg-white"
          />
        ) : isPdf && (nonMediaPreview?.status === 'loading' || nonMediaPreview?.status === 'idle') ? (
          <div className="w-full max-w-5xl rounded-lg border border-white/10 bg-black/60 px-6 py-10 text-center text-sm text-white/80">
            {t("Loading PDF preview...")}</div>
        ) : isPdf ? (
          <div className="w-full max-w-3xl rounded-lg border border-white/10 bg-black/60 px-6 py-12 flex flex-col items-center justify-center gap-4 text-sm text-white/80">
            <div className="p-4 bg-white/5 rounded-full">
              {getFileTypeIcon(currentFile.type, "size-12 text-white/60")}
            </div>
            <p>{t("This file cannot be previewed in the dialog.")}</p>
          </div>
        ) : null}
        {!isImage && !isVideo && !isAudio && !isPdf && (
          nonMediaPreview?.status === 'loading' || nonMediaPreview?.status === 'idle' ? (
            <div className="w-[min(96vw,1100px)] rounded-lg border border-white/10 bg-black/60 px-6 py-10 text-center text-sm text-white/80">
              {t("Loading text preview...")}</div>
          ) : nonMediaPreview?.status === 'text' ? (
            <pre className="max-h-[90vh] w-[min(96vw,1100px)] overflow-auto rounded-lg border border-white/10 bg-background/95 p-6 text-left text-xs leading-6 text-foreground whitespace-pre-wrap shadow-2xl">
              {nonMediaPreview.content}
            </pre>
          ) : nonMediaPreview?.status === 'error' ? (
            <div className="w-full max-w-3xl rounded-lg border border-destructive/40 bg-background/95 px-6 py-10 text-sm text-destructive">
              {t(nonMediaPreview.message)}
            </div>
          ) : (
            <div className="w-full max-w-3xl rounded-lg border border-white/10 bg-black/60 px-6 py-12 flex flex-col items-center justify-center gap-4 text-sm text-white/80">
              <div className="p-4 bg-white/5 rounded-full">
                {getFileTypeIcon(currentFile.type, "size-12 text-white/60")}
              </div>
              <p>{t("This file cannot be previewed in the dialog.")}</p>
            </div>
          )
        )}
      </div>

      <div className="absolute top-4 left-4 z-50 flex items-center gap-3">
        <div className="text-white/90 text-sm font-medium bg-black/40 px-3 py-1.5 rounded-full backdrop-blur-sm max-w-[50vw] truncate">
          {currentIndex + 1} / {files.length} - {currentFile.name}
        </div>
        {isImage && (
          <div className="text-white/90 text-sm font-medium bg-black/40 px-3 py-1.5 rounded-full backdrop-blur-sm">
            {Math.round(scale * 100)}%
          </div>
        )}
      </div>
    </PageDialog>
  );
}
