import { useMemo } from 'react';
import { useResolvedIds } from '@admin/common/query/resolve-cached';
import { cmsApi } from '@admin/api/modules/cms';
import type { CmsEntryEditorResolveItem } from '@admin/api/modules/cms-entry';
import { useCmsSite } from '@admin/features/cms/site/site-state';
import { editorResourceCacheScope, loadEditorResources } from '../assets/lib/resolve-editor-resources';
import { cmsBrowserAssetKindRole } from '../assets/lib/asset-kind';
import { cmsResolvedModuleKey, isCmsStoredAssetType, type CmsResolvedEditorResource } from './editor-document';

export function useCmsFormSiteId() {
  const { activeSiteId } = useCmsSite();
  return activeSiteId || '';
}

function useActiveSiteId() {
  return useCmsFormSiteId();
}

export function cmsEntryResolveScope(siteId: string) {
  return ['cms-entry', siteId] as const;
}


export function useResolvedCmsAssets(ids: readonly string[]) {
  const resolvedSiteId = useActiveSiteId();
  const stableIds = [...new Set(ids)].sort();
  const query = useResolvedIds({
    scope: editorResourceCacheScope(resolvedSiteId),
    ids: stableIds.map((id) => `cms:${id}`),
    enabled: Boolean(resolvedSiteId) && stableIds.length > 0,
    load: loadEditorResources(resolvedSiteId),
    idOf: (row) => row.key,
  });
  const data = query.data?.flatMap((row) => row.item.kind === 'cmsAsset' ? [row.item as CmsResolvedEditorResource] : []);
  return { ...query, data };
}

export function useResolvedCmsModuleEntries(references: readonly Readonly<{ reference: string; id: string }>[]) {
  const resolvedSiteId = useActiveSiteId();
  const entries = useMemo(
    () => [...new Map(references.filter((item) => item.reference && item.id).map((item) => [`${item.reference}:${item.id}`, { reference: item.reference, id: item.id }] as const)).values()]
      .sort((left, right) => left.reference.localeCompare(right.reference) || left.id.localeCompare(right.id)),
    [references],
  );
  const resolvedEntries = useResolvedIds({
    scope: cmsEntryResolveScope(resolvedSiteId),
    ids: entries.map((item) => item.id),
    enabled: Boolean(resolvedSiteId) && entries.length > 0,
    load: (ids) => {
      const referencesById = new Map(entries.map((item) => [item.id, item.reference]));
      return cmsApi.entry.resolve({
        siteId: resolvedSiteId,
        entries: ids.map((id) => {
          const reference = referencesById.get(id);
          return reference ? { reference: `module.${reference}`, id } : { id };
        }),
      });
    },
    idOf: (item) => item.id,
  });
  const knownUrls = new Map((resolvedEntries.data ?? []).flatMap((entry) => entry.image?.assetId && entry.image.url ? [[entry.image.assetId, entry.image.url] as const] : []));
  const imageIds = [...new Set((resolvedEntries.data ?? []).flatMap((entry) => entry.image?.assetId && !knownUrls.has(entry.image.assetId) ? [entry.image.assetId] : []))];
  const images = useResolvedCmsAssets(imageIds);
  const imageUrls = new Map([
    ...knownUrls,
    ...(images.data ?? []).flatMap((asset) => asset.kind === 'cmsAsset' && cmsBrowserAssetKindRole(typeof asset.type === 'string' ? asset.type : '', 'poster') && asset.url ? [[asset.id, asset.url] as const] : []),
  ]);
  const resolved = new Map<string, {
    id: string;
    reference: string;
    label?: string;
    href?: string;
    remark?: string;
    image?: { assetId: string; url?: string };
    entryLink?: NonNullable<CmsEntryEditorResolveItem['link']>;
  }>();
  for (const entry of resolvedEntries.data ?? []) {
    const moduleKey = cmsResolvedModuleKey(entry.reference);
    const assetId = entry.image?.assetId;
    const title = entry.title?.trim();
    resolved.set(`${moduleKey}:${entry.id}`, {
      id: entry.id,
      reference: moduleKey,
      ...(title && title !== entry.id ? { label: title } : {}),
      ...(entry.href ? { href: entry.href } : {}),
      ...(entry.remark ? { remark: entry.remark } : {}),
      ...(assetId ? { image: { assetId, ...(imageUrls.has(assetId) ? { url: imageUrls.get(assetId) } : {}) } } : {}),
      ...(entry.link ? { entryLink: entry.link } : {}),
    });
  }
  return { data: resolved, isLoading: resolvedEntries.isLoading, isError: resolvedEntries.isError, hasResult: resolvedEntries.data !== undefined };
}

export function useResolvedCmsLinks(ids: readonly string[]) {
  const resolvedSiteId = useActiveSiteId();
  const stableIds = [...new Set(ids)].sort();
  const query = useResolvedIds({
    scope: editorResourceCacheScope(resolvedSiteId),
    ids: stableIds.map((id) => `cms:${id}`),
    enabled: Boolean(resolvedSiteId) && stableIds.length > 0,
    load: loadEditorResources(resolvedSiteId),
    idOf: (row) => row.key,
  });
  const links = (query.data ?? []).flatMap((row) => {
    const asset = row.item;
    if (asset.kind !== 'cmsAsset') return [];
    const assetType: unknown = asset.type;
    if (typeof assetType !== 'string' || !isCmsStoredAssetType(assetType)) return [];
    return [{ id: asset.id, type: assetType, title: asset.name ?? '', href: asset.url ?? '', ...(asset.remark ? { remark: asset.remark } : {}) }];
  });
  return { ...query, data: new Map(links.map((link) => [link.id, link])), hasResult: query.data !== undefined };
}
