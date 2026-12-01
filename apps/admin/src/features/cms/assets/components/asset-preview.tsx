import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FileIcon, FileVideo, X } from "lucide-react";
import { PageDialog } from "@admin/common/shell/page-dialog";

import {
  FilePreviewLightbox,
  type FilePreviewContentState,
  type PreviewFileValue,
} from "@admin/common/form/upload";
import { Button } from "@admin/common/ui/button";
import {
  isPdfMimeType,
  isTextPreviewMimeType,
  mimeTypeEssence,
} from "@admin/features/internal/storage/public";
import { cmsAssetBrowserUrl } from "../lib/browser-url";
import {
  cmsPreviewMediaKind,
  isCmsPreviewableMime,
  resolveCmsBrowseAssetPreviewMime,
} from "../lib/preview-mime";
import type { CmsAssetResource } from "../lib/asset";
import { t, msg } from "@admin/common/i18n";

export const getCmsAssetPreviewUrl = (asset: CmsAssetResource) =>
  asset.delivery?.url ? cmsAssetBrowserUrl(asset.delivery.url) : undefined;

export function cmsAssetPreviewMimeType(asset: CmsAssetResource): string {
  return resolveCmsBrowseAssetPreviewMime(asset) ?? "application/octet-stream";
}

type FileMediaPreview = {
  mediaUrl: string;
  failed: boolean;
  compact: boolean;
  className: string;
  alt: string;
  onError: () => void;
};

const fileMediaPreviews = {
  image(input: FileMediaPreview): ReactNode | undefined {
    if (input.failed) return undefined;
    return (
      <img
        src={input.mediaUrl}
        alt={input.alt}
        className={input.className}
        referrerPolicy="no-referrer"
        onError={input.onError}
      />
    );
  },
  video(input: FileMediaPreview): ReactNode | undefined {
    return input.compact ? (
      <FileVideo className="size-12 text-muted-foreground" />
    ) : (
      <video src={input.mediaUrl} controls className={input.className} />
    );
  },
  audio(input: FileMediaPreview): ReactNode | undefined {
    return input.compact ? (
      <FileIcon className="size-12 text-muted-foreground" />
    ) : (
      <audio src={input.mediaUrl} controls className="w-full" />
    );
  },
} satisfies Record<NonNullable<ReturnType<typeof cmsPreviewMediaKind>>, (input: FileMediaPreview) => ReactNode | undefined>;

export function isCmsAssetPreviewable(asset: CmsAssetResource): boolean {
  if (asset.resolution === "missing") return false;
  if (asset.delivery?.type === "embed" && asset.delivery.url) return true;
  if (asset.delivery?.type !== "file" || !asset.delivery.url) return false;
  return isCmsPreviewableMime(resolveCmsBrowseAssetPreviewMime(asset));
}

export function CmsAssetPreview({
  asset,
  compact = false,
}: {
  asset: CmsAssetResource;
  compact?: boolean;
}) {
  const delivery = asset.delivery;
  const mediaUrl = delivery?.url
    ? delivery.type === "file"
      ? cmsAssetBrowserUrl(delivery.url)
      : delivery.url
    : undefined;
  const [failedUrl, setFailedUrl] = useState<string>();
  const className = compact
    ? "h-full w-full object-cover"
    : "max-h-[65vh] max-w-full rounded-md object-contain";
  const mediaKind =
    delivery?.type === "file"
      ? cmsPreviewMediaKind(resolveCmsBrowseAssetPreviewMime(asset))
      : undefined;
  if (delivery?.type === "file" && mediaKind && mediaUrl) {
    const preview = fileMediaPreviews[mediaKind]({
      mediaUrl,
      failed: failedUrl === mediaUrl,
      compact,
      className,
      alt: asset.alt ?? asset.title,
      onError: () => setFailedUrl(mediaUrl),
    });
    if (preview) return preview;
  }
  if (delivery?.type === "embed")
    return compact ? (
      <FileIcon className="size-12 text-muted-foreground" />
    ) : (
      <iframe
        src={delivery.url}
        title={asset.title}
        className="aspect-video w-full rounded-md border-0"
        allow="accelerometer; autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
      />
    );
  return (
    <FileIcon
      className={
        compact
          ? "size-12 text-muted-foreground"
          : "size-20 text-muted-foreground"
      }
    />
  );
}

/** Full-screen embed host; z-index matches FilePreviewLightbox so it covers Sheets. */
export function CmsEmbedPreviewLayer({
  open,
  title,
  onOpenChange,
  children,
}: {
  open: boolean;
  title: string;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <PageDialog
      open={open}
      onOpenChange={onOpenChange}
      layout="preview"
      showCloseButton={false}
      title={title}
      description={t("Embedded media preview")}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("Close preview")}
        className="absolute top-4 right-4 z-50 h-12 w-12 rounded-full border border-white/10 bg-black/50 text-white hover:bg-black/70 hover:text-white"
        onClick={() => onOpenChange(false)}
      >
        <X className="!h-6 !w-6" />
      </Button>
      {children}
    </PageDialog>
  );
}

export function isCmsFetchedPreviewMime(type: string) {
  return (
    isPdfMimeType(type) ||
    isTextPreviewMimeType(type) ||
    mimeTypeEssence(type) === "application/octet-stream"
  );
}

function looksLikeText(bytes: Uint8Array) {
  const sample = bytes.subarray(0, 8192);
  if (sample.includes(0)) return false;
  let controls = 0;
  for (const byte of sample) {
    if (byte < 9 || (byte > 13 && byte < 32)) controls += 1;
  }
  return sample.length === 0 || controls / sample.length < 0.02;
}

/** Text and PDF previews are read from the service, the same way Storage does. */
export function useCmsFileContentPreview(file: PreviewFileValue | undefined) {
  const [state, setState] = useState<FilePreviewContentState>({ status: "idle" });
  const url = file && isCmsFetchedPreviewMime(file.type) ? file.url : undefined;
  const type = file?.type;

  useEffect(() => {
    if (!url || !type) return;
    let active = true;
    let objectUrl: string | undefined;
    setState({ status: "loading" });
    void (async () => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(msg("Failed to load preview"));
        if (isPdfMimeType(type)) {
          objectUrl = URL.createObjectURL(await response.blob());
          if (!active) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          setState({ status: "pdf", objectUrl });
          return;
        }
        if (mimeTypeEssence(type) === "application/octet-stream") {
          const length = Number(response.headers.get("content-length"));
          if (Number.isFinite(length) && length > 1_000_000) {
            await response.body?.cancel();
            if (active) setState({ status: "unsupported" });
            return;
          }
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (!active) return;
          if (bytes.byteLength > 1_000_000 || !looksLikeText(bytes)) {
            setState({ status: "unsupported" });
            return;
          }
          const decoded = new TextDecoder().decode(bytes);
          setState({
            status: "text",
            content:
              decoded.length > 200000
                ? `${decoded.slice(0, 200000)}\n\n... truncated`
                : decoded,
          });
          return;
        }
        const content = await response.text();
        if (!active) return;
        setState({
          status: "text",
          content:
            content.length > 200000
              ? `${content.slice(0, 200000)}\n\n... truncated`
              : content,
        });
      } catch (error) {
        if (!active) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : msg("Failed to load preview"),
        });
      }
    })();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [type, url]);

  return url ? state : ({ status: "idle" } satisfies FilePreviewContentState);
}

function toPreviewFile(asset: CmsAssetResource): PreviewFileValue | null {
  if (asset.delivery?.type !== "file" || !asset.delivery.url) return null;
  return {
    id: asset.extensionId ?? `${asset.sourceId}:${asset.resourceId}`,
    url: cmsAssetBrowserUrl(asset.delivery.url),
    name: asset.title,
    type: cmsAssetPreviewMimeType(asset),
  };
}

/** Host for Actions → Preview on CMS Asset browsers. */
export function useCmsAssetPreview(assets: readonly CmsAssetResource[]) {
  const [previewIndex, setPreviewIndex] = useState(-1);
  const [embedAsset, setEmbedAsset] = useState<CmsAssetResource>();

  const previewableFiles = useMemo(
    () =>
      assets.flatMap((asset) => {
        if (asset.delivery?.type === "embed") return [];
        if (!isCmsAssetPreviewable(asset)) return [];
        const file = toPreviewFile(asset);
        return file ? [file] : [];
      }),
    [assets],
  );

  const openPreview = (asset: CmsAssetResource) => {
    if (!isCmsAssetPreviewable(asset)) return;
    if (asset.delivery?.type === "embed") {
      setEmbedAsset(asset);
      return;
    }
    const id = asset.extensionId ?? `${asset.sourceId}:${asset.resourceId}`;
    const index = previewableFiles.findIndex((file) => file.id === id);
    if (index < 0) return;
    setPreviewIndex(index);
  };
  const currentFile =
    previewIndex >= 0 ? previewableFiles[previewIndex] : undefined;
  const contentPreview = useCmsFileContentPreview(
    currentFile && isCmsFetchedPreviewMime(currentFile.type)
      ? currentFile
      : undefined,
  );

  const previewUi = (
    <>
      <FilePreviewLightbox
        files={previewableFiles}
        initialIndex={previewIndex}
        open={previewIndex >= 0}
        onOpenChange={(open) => {
          if (!open) setPreviewIndex(-1);
        }}
        onIndexChange={setPreviewIndex}
        nonMediaPreview={
          currentFile && isCmsFetchedPreviewMime(currentFile.type)
            ? contentPreview
            : undefined
        }
      />
      <CmsEmbedPreviewLayer
        open={Boolean(embedAsset)}
        title={embedAsset?.title ?? t("Preview")}
        onOpenChange={(open) => {
          if (!open) setEmbedAsset(undefined);
        }}
      >
        {embedAsset ? (
          <div className="w-[min(96vw,960px)]">
            <CmsAssetPreview asset={embedAsset} />
          </div>
        ) : null}
      </CmsEmbedPreviewLayer>
    </>
  );

  return { openPreview, previewUi, isPreviewable: isCmsAssetPreviewable };
}
