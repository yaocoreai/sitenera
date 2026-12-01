import { useMemo, useState } from "react";

import {
  FilePreviewLightbox,
  type PreviewFileValue,
} from "@admin/common/form/upload";
import {
  CmsEmbedPreviewLayer,
  isCmsFetchedPreviewMime,
  useCmsFileContentPreview,
} from "../assets/components/asset-preview";
import { cmsAssetBrowserUrl } from "../assets/lib/browser-url";
import { isCmsEmbedProvider } from "../assets/lib/embed-provider";
import {
  isCmsPreviewableMime,
  resolveCmsAssetPreviewMime,
} from "../assets/lib/preview-mime";
import type { CmsAssetDelivery } from "../contract/asset-delivery.ts";
import type { CmsAssetType, CmsResolvedEditorResource } from "./editor-document";
import { t } from "@admin/common/i18n";


type EditorPreviewDelivery =
  | Readonly<{ type: "file"; url: string; contentType?: string }>
  | Readonly<{ type: "embed"; provider: string; url: string }>;

type EditorPreviewDeliveryCover = [EditorPreviewDelivery["type"]] extends [CmsAssetDelivery]
  ? [CmsAssetDelivery] extends [EditorPreviewDelivery["type"]] ? true : never
  : never;
const editorPreviewDeliveryCover: EditorPreviewDeliveryCover = true;
void editorPreviewDeliveryCover;

export function editorAssetPreviewMimeType(
  resource: Pick<
    CmsResolvedEditorResource,
    "type" | "name" | "url" | "contentType"
  >,
) {
  return resolveCmsAssetPreviewMime({
    contentType: resource.contentType,
    name: resource.name,
    url: resource.url,
    assetType: resource.type,
  });
}

export function isCmsEditorAssetPreviewable(
  resource: CmsResolvedEditorResource | undefined,
) {
  if (!resource?.url) return false;
  if (isCmsEmbedProvider(resource.provider)) return true;
  return isCmsPreviewableMime(editorAssetPreviewMimeType(resource));
}

/** Map extension.read / browse delivery onto the thin resolve preview shape. */
export function toEditorPreviewResource(input: {
  id: string;
  type: CmsAssetType;
  name: string;
  contentType?: string;
  delivery?: EditorPreviewDelivery;
}): CmsResolvedEditorResource | undefined {
  if (!input.delivery?.url) return undefined;
  const contentType =
    input.delivery.type === "file"
      ? input.delivery.contentType ?? input.contentType
      : undefined;
  return {
    kind: "cmsAsset",
    id: input.id,
    type: input.type,
    name: input.name,
    url:
      input.delivery.type === "file"
        ? cmsAssetBrowserUrl(input.delivery.url)
        : input.delivery.url,
    ...(input.delivery.type === "embed"
      ? { provider: input.delivery.provider }
      : contentType
        ? { contentType }
        : {}),
  };
}

function toPreviewFile(
  resource: CmsResolvedEditorResource,
): PreviewFileValue | null {
  if (!resource.url || isCmsEmbedProvider(resource.provider)) return null;
  const type = editorAssetPreviewMimeType(resource);
  if (!type || !isCmsPreviewableMime(type)) return null;
  return {
    id: resource.id,
    url: cmsAssetBrowserUrl(resource.url),
    name: resource.name,
    type,
  };
}

/** Content-form preview for resolve resources. Does not call Storage APIs. */
export function useCmsEditorAssetPreview(
  resources: readonly (CmsResolvedEditorResource | undefined)[],
) {
  const [previewIndex, setPreviewIndex] = useState(-1);
  const [embed, setEmbed] = useState<CmsResolvedEditorResource>();
  const previewableFiles = useMemo(
    () =>
      resources.flatMap((resource, index) => {
        if (!resource) return [];
        const file = toPreviewFile(resource);
        return file ? [{ ...file, id: `${resource.id}:${index}` }] : [];
      }),
    [resources],
  );

  const openPreview = (slotIndex: number) => {
    const resource = resources[slotIndex];
    if (!isCmsEditorAssetPreviewable(resource) || !resource) return;
    if (isCmsEmbedProvider(resource.provider)) {
      setEmbed(resource);
      return;
    }
    const index = previewableFiles.findIndex(
      (file) => file.id === `${resource.id}:${slotIndex}`,
    );
    if (index < 0) return;
    setPreviewIndex(index);
  };
  const currentFile =
    previewIndex >= 0 ? previewableFiles[previewIndex] : undefined;
  const fetched =
    currentFile && isCmsFetchedPreviewMime(currentFile.type)
      ? currentFile
      : undefined;
  const contentPreview = useCmsFileContentPreview(fetched);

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
        nonMediaPreview={fetched ? contentPreview : undefined}
      />
      <CmsEmbedPreviewLayer
        open={Boolean(embed)}
        title={embed?.name ?? t("Preview")}
        onOpenChange={(open) => {
          if (!open) setEmbed(undefined);
        }}
      >
        {embed ? (
          <iframe
            src={embed.url}
            title={embed.name}
            className="aspect-video w-[min(96vw,960px)] rounded-md border-0 bg-black shadow-2xl"
            allow="accelerometer; autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
          />
        ) : null}
      </CmsEmbedPreviewLayer>
    </>
  );

  return { openPreview, previewUi, isPreviewable: isCmsEditorAssetPreviewable };
}
