import { useQuery } from "@tanstack/react-query";
import { buildAssetBrowserQueryInput } from "../lib/browser-query";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsAssetSource } from "../lib/asset";

export type UseAssetBrowserQueryInput = Readonly<{
  source?: CmsAssetSource;
  directoryId?: string;
  directory?: string;
  keyword?: string;
  type?: string;
  status?: string;
  page: number;
  pageSize: number;
  enabled?: boolean;
}>;

/** Shared Asset Source browse for manage page and selector sheet. */
export function useAssetBrowserQuery({
  source,
  directoryId,
  directory,
  keyword = "",
  type = "all",
  status = "all",
  page,
  pageSize,
  enabled = true,
}: UseAssetBrowserQueryInput) {
  return useQuery({
    queryKey: [
      "cms-asset-browser",
      source?.id ?? null,
      directoryId ?? null,
      directory ?? null,
      keyword,
      type,
      status,
      page,
      pageSize,
    ],
    queryFn: () =>
      cmsApi.asset.source.browse({
        sourceId: source!.id,
        ...buildAssetBrowserQueryInput({
          source: source!,
          directoryId,
          directory,
          keyword,
          type,
          status,
          page,
          pageSize,
        }),
      }),
    enabled: enabled && Boolean(source),
  });
}
