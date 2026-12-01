import { useState } from "react";
import { FileVisual } from "@admin/common/form/upload";
import { cmsBrowserAssetKindRole } from "../lib/asset-kind";
import { cmsAssetBrowserUrl } from "../lib/browser-url";
import { isCmsEmbedProvider } from "../lib/embed-provider";
import {
  cmsAssetCardImageUrl,
  cmsAssetDeliveryResourceId,
} from "../lib/poster-card";

export function resolvedCmsAssetCardFields(resource: {
  name: string;
  type: string;
  url?: string;
  provider?: string;
  resourceId?: string;
  posterExtensionId?: string | null;
  poster?: { url?: string } | null;
}) {
  return {
    title: resource.name,
    assetType: resource.type,
    providerKey: resource.provider,
    resourceId: resource.resourceId ?? cmsAssetDeliveryResourceId(resource.provider, resource.url),
    poster: resource.poster,
    posterExtensionId: resource.posterExtensionId,
    fileUrl:
      resource.url && !isCmsEmbedProvider(resource.provider)
        ? resource.url
        : undefined,
  };
}

/** Card thumbnail shared by the asset browser and content-form file fields. */
export function CmsAssetCardVisual({
  title,
  assetType,
  providerKey,
  resourceId,
  poster,
  posterExtensionId,
  mimeType,
  fileUrl,
  sizes,
  iconClassName,
  imageClassName,
  className,
}: {
  title: string;
  assetType?: string;
  providerKey?: string;
  resourceId?: string;
  poster?: { url?: string } | null;
  posterExtensionId?: string | null;
  mimeType: string;
  fileUrl?: string;
  sizes: string;
  iconClassName: string;
  imageClassName?: string;
  className?: string;
}) {
  const storedImage = cmsAssetCardImageUrl({
    poster,
    posterExtensionId,
    providerKey,
    assetType,
    resourceId,
  });
  const youtubeImage = cmsAssetCardImageUrl({
    providerKey,
    assetType,
    resourceId,
  });
  const imageUrls = [
    ...new Set(
      [storedImage, youtubeImage].flatMap((url) =>
        url ? [cmsAssetBrowserUrl(url)] : [],
      ),
    ),
  ];
  const resolvedFileUrl = fileUrl ? cmsAssetBrowserUrl(fileUrl) : undefined;
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(new Set());
  const imageUrl = imageUrls.find((url) => !failedUrls.has(url));
  const posterIcon = !imageUrl && Boolean(posterExtensionId) && !cmsBrowserAssetKindRole(assetType ?? "", "poster");
  if (imageUrl) {
    return (
      <div className="relative size-full">
        <img
          src={imageUrl}
          alt={title}
          sizes={sizes}
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover"
          onError={() =>
            setFailedUrls((current) => new Set(current).add(imageUrl))
          }
        />
      </div>
    );
  }
  return (
    <FileVisual
      mimeType={posterIcon ? "image/*" : mimeType}
      url={posterIcon ? undefined : resolvedFileUrl}
      name={title}
      className={className ?? "size-full"}
      imageClassName={imageClassName}
      iconClassName={iconClassName}
      sizes={sizes}
    />
  );
}
