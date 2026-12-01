export const cmsAssetDeliveries = ["file", "embed"] as const;
export type CmsAssetDelivery = (typeof cmsAssetDeliveries)[number];

export function cmsAssetDelivery(value: unknown): CmsAssetDelivery | undefined {
  return typeof value === "string" && (cmsAssetDeliveries as readonly string[]).includes(value)
    ? value as CmsAssetDelivery
    : undefined;
}
