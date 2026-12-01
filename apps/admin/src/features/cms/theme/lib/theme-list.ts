import { cmsApi } from "@admin/api/modules/cms";

const themeListFreshMs = 5 * 60_000;

export function themeListQueryOptions(siteId: string) {
  return {
    queryKey: ["cms", "themes", siteId] as const,
    queryFn: () => cmsApi.theme.list({ siteId }),
    staleTime: themeListFreshMs,
  };
}
