export const cmsDefinitionOwners = ["site", "siteModule"] as const;
export type CmsDefinitionOwner = (typeof cmsDefinitionOwners)[number];

export const cmsDefinitionTargets = ["site", "siteModule", "siteModuleEntry"] as const;
export type CmsDefinitionTarget = (typeof cmsDefinitionTargets)[number];

export const cmsValueOwners = ["site", "siteModule", "siteModuleEntry"] as const;
export type CmsValueOwner = (typeof cmsValueOwners)[number];

export function isCmsValueOwner(value: string): value is CmsValueOwner {
  return (cmsValueOwners as readonly string[]).includes(value);
}
