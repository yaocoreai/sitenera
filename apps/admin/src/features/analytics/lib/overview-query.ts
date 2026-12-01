import { analyticsApi } from "@admin/api/modules/analytics";

export const analyticsOverviewFreshMs = 5 * 60_000;

export function analyticsOverviewQueryOptions(siteId: string, from: string, to: string, timeZone: string) {
  return {
    queryKey: ["analytics", "overview", siteId, from, to, timeZone] as const,
    queryFn: () => analyticsApi.overview({ siteId, from, to }),
    staleTime: analyticsOverviewFreshMs,
  };
}

export function analyticsSettingsQueryOptions(siteId: string) {
  return {
    queryKey: ["analytics", "settings", siteId] as const,
    queryFn: () => analyticsApi.settings(siteId),
    staleTime: analyticsOverviewFreshMs,
  };
}
