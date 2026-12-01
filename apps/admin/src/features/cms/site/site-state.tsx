import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { forgetCurrentCmsSite, readCurrentCmsSite } from "@admin/api/modules/cms-site";
import type { SiteRow } from "./lib/site";
import { siteShellIdentityQueryRoot } from "./lib/site-shell-identity";
import { listenForThemeSync } from "../sync/lib/sync-cache";

export type CmsSite = SiteRow;

export const cmsSiteQueryKey = ["cms", "sites", "current"] as const;

export function invalidateCmsSiteQueries(queryClient: QueryClient) {
  forgetCurrentCmsSite();
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: cmsSiteQueryKey, exact: true }),
    queryClient.invalidateQueries({ queryKey: siteShellIdentityQueryRoot }),
    queryClient.invalidateQueries({ queryKey: ["internal", "translation"] }),
  ]);
}

type SiteContextValue = {
  activeSite?: CmsSite;
  activeSiteId: string;
  isLoading: boolean;
  error?: Error;
};

const SiteContext = createContext<SiteContextValue | null>(null);

export function CmsSiteProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: cmsSiteQueryKey,
    queryFn: () => readCurrentCmsSite(),
    staleTime: 60_000,
  });
  const site = query.data ?? undefined;
  const siteId = site?.id;
  useEffect(() => siteId ? listenForThemeSync(client, siteId) : undefined, [client, siteId]);
  const value = useMemo<SiteContextValue>(
    () => ({
      activeSite: site,
      activeSiteId: site?.id ?? "",
      isLoading: query.isLoading,
      error: query.error instanceof Error ? query.error : undefined,
    }),
    [query.error, query.isLoading, site],
  );

  return <SiteContext.Provider value={value}>{children}</SiteContext.Provider>;
}

export function useCmsSite() {
  const value = useContext(SiteContext);
  if (!value) throw new Error("useCmsSite must be used inside CmsSiteProvider");
  return value;
}
