export const cmsPublicCacheModes = ["public", "no-store", "skip"] as const;
export type CmsPublicCacheMode = (typeof cmsPublicCacheModes)[number];

export function cmsPublicCacheMode(value: unknown): CmsPublicCacheMode {
  return typeof value === "string" && (cmsPublicCacheModes as readonly string[]).includes(value) ? value as CmsPublicCacheMode : "skip";
}
