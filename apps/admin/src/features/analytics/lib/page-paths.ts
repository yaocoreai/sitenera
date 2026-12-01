import { cmsEntryApi } from "@admin/api/modules/cms-entry";
import { useResolvedIds } from "@admin/common/query/resolve-cached";
import { cmsEntryResolveScope, publicRecordHref, useCmsSite, type CmsSite } from "@admin/features/cms/public";
import { dimensionLabel } from "./format";

const entryIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function knownPagePath(path: string | undefined) {
  const value = path?.trim();
  return value?.startsWith("/") ? value : undefined;
}

export function useAnalyticsPageRows(rows: readonly { key: string; label?: string; path?: string; pageviews: number }[]) {
  const { activeSite } = useCmsSite();
  const siteId = activeSite?.id ?? "";
  const ids = [...new Set(rows.flatMap((row) => entryIdPattern.test(row.key) && !knownPagePath(row.path) ? [row.key] : []))].sort();
  const enabled = Boolean(siteId) && ids.length > 0;
  const resolved = useResolvedIds({
    scope: cmsEntryResolveScope(siteId),
    ids,
    enabled,
    load: (chunk) => cmsEntryApi.resolve({
      siteId,
      entries: chunk.map((id) => ({ id })),
    }),
    idOf: (item) => item.id,
  });
  const hrefById = new Map((resolved.data ?? []).flatMap((item) => {
    const href = item.href?.trim();
    return href ? [[item.id, href] as const] : [];
  }));
  const pending = ids.length > 0 && (!siteId || resolved.isPending);
  return {
    pending,
    rows: rows.map((row) => {
      const label = knownPagePath(row.path) ?? pageLabel(row, hrefById.get(row.key), pending);
      return {
        key: row.key,
        label,
        href: pageHref(label, activeSite),
        pageviews: row.pageviews,
      };
    }),
  };
}

function pageHref(label: string, site: CmsSite | undefined) {
  const path = label.trim();
  if (!site || !path.startsWith("/") || path.startsWith("//")) return undefined;
  try {
    return publicRecordHref(path, site);
  } catch {
    return undefined;
  }
}

function pageLabel(row: { key: string; label?: string }, href: string | undefined, pending: boolean) {
  if (href) return href;
  if (pending && entryIdPattern.test(row.key)) return "";
  return row.label?.trim() || dimensionLabel("page", row.key);
}
