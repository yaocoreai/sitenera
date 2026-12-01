import { adminIconPath } from "@admin/api/http/admin-icon-path";
import { primarySiteHost, type SiteRow } from "./site";
import { msg } from "@admin/common/i18n";

export const siteShellIconPath = adminIconPath;

export const siteStatusLabel = msg("Site status");
export const siteOpenLabel = msg("Site open");
export const siteClosedLabel = msg("Site closed");

export const siteShellIdentityQueryRoot = ["cms", "site-shell-identity"] as const;

export function siteShellIdentityQueryKey(siteId: string) {
  return [...siteShellIdentityQueryRoot, siteId] as const;
}

export type SiteShellIdentityPatch = Readonly<{
  title?: string;
  description?: string;
  imageUrl?: string;
}>;

export function siteShellIdentityPatch(
  site: Pick<SiteRow, "remark" | "status" | "domains"> | undefined,
  imageUrl?: string,
  name?: string,
): SiteShellIdentityPatch | undefined {
  if (!site) return undefined;
  const title = site.remark?.trim() || name?.trim() || undefined;
  const description = site.status === "inactive" ? siteClosedLabel : title ? (primarySiteHost(site) ?? "") : undefined;
  if (!title && description === undefined && !imageUrl) return undefined;
  return {
    ...(title ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(imageUrl ? { imageUrl } : {}),
  };
}
