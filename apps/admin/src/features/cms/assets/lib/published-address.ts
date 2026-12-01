import { cmsAssetEditorViewableAddress } from "./editor-metadata.ts";

const storedContentPath = "/_/public/storage/content";

export function cmsAssetPublishedAddress(input: {
  resourceDriverKey?: string;
  resolution?: unknown;
  deliveryUrl?: unknown;
  publishedUrl?: unknown;
  resourceId?: unknown;
}) {
  const published = typeof input.publishedUrl === "string" ? input.publishedUrl.trim() : "";
  if (published) return published;
  const deliveryUrl = typeof input.deliveryUrl === "string" ? input.deliveryUrl : undefined;
  const resourceId = typeof input.resourceId === "string" ? input.resourceId : undefined;
  const authored = cmsAssetEditorViewableAddress({
    resourceDriverKey: input.resourceDriverKey,
    resolution: input.resolution,
    deliveryUrl,
    resourceId,
  });
  const address = authored || deliveryUrl?.trim() || "";
  if (!address) return "";
  return storageSitePath(address) || address;
}

function storageSitePath(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://storage.local");
  } catch {
    return "";
  }
  if (parsed.origin !== "http://storage.local" || parsed.pathname !== storedContentPath) return "";
  const deliveryPath = parsed.searchParams.get("deliveryPath")?.trim() ?? "";
  if (!deliveryPath || deliveryPath.split("/").some((part) => !part || part === "." || part === "..")) return "";
  const path = deliveryPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `/storage/${path}`;
}
