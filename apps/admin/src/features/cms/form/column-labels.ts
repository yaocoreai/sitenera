import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { requestAppForm } from "@admin/common/form/app-form-load";
import { useAppFormPublication } from "@admin/common/form/registry-context";
import type { CmsResourceName } from "../contract/resource-name.ts";
import { cmsValueTypeShape } from "../contract/value-resource.ts";
import { isCmsValueTypeName } from "../contract/value-type.ts";
import { useCmsSite } from "@admin/features/cms/site/site-state";
import { resolveCmsColumnResourceLabels } from "./column-resource-labels";
import { cmsAssetColumnThumbnail } from "../assets/lib/poster-card";
import { structuredColumnLead } from "./setting-summary-match";
import type { SettingField } from "../theme/data/settings";
import {
  cmsEntryLinkParts,
  cmsStoredLinkRole,
  formatAssetReference,
  isCmsLinkStored,
  moduleKeyFromReference,
  parseCmsReference,
  type CmsResolvedEditorResource,
  type ParsedCmsReference,
} from "./editor-document";
import {
  useResolvedCmsAssets,
  useResolvedCmsLinks,
  useResolvedCmsModuleEntries,
} from "./resource-context";

type ColumnReferenceBuckets = {
  assetIds: Set<string>;
  resources: Map<string, Set<string>>;
  modules: Map<string, Set<string>>;
};

const columnBucketKinds = {
  asset: "assetIds",
  module: "modules",
} as const satisfies Record<CmsResourceName, keyof ColumnReferenceBuckets>;

const columnReferenceWriters = {
  asset: (id: string, _parsed: ParsedCmsReference, buckets: ColumnReferenceBuckets) => {
    buckets[columnBucketKinds.asset].add(id);
  },
  resource: (id: string, parsed: ParsedCmsReference, buckets: ColumnReferenceBuckets) => {
    if (parsed.kind !== "resource") return;
    const ids = buckets.resources.get(parsed.resource) ?? new Set<string>();
    ids.add(id);
    buckets.resources.set(parsed.resource, ids);
  },
  module: (id: string, parsed: ParsedCmsReference, buckets: ColumnReferenceBuckets) => {
    if (parsed.kind !== "module") return;
    const ids = buckets.modules.get(parsed.moduleKey) ?? new Set<string>();
    ids.add(id);
    buckets.modules.set(parsed.moduleKey, ids);
  },
} satisfies Record<ParsedCmsReference["kind"], (id: string, parsed: ParsedCmsReference, buckets: ColumnReferenceBuckets) => void>;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const columnVisibleCount = 1;

export function columnLabelSources(type: string | undefined, value: unknown): readonly unknown[] {
  if (value == null) return [];
  if (!isCmsValueTypeName(type)) return [value];
  const shape = cmsValueTypeShape(type);
  if (shape.walk !== "none") return [];
  if (!shape.many) return [value];
  return Array.isArray(value) ? value.slice(0, columnVisibleCount) : [value];
}

export function columnCardImageValue(
  type: "object" | "array" | "tree",
  value: unknown,
  fields: readonly SettingField[],
) {
  const imageId = structuredColumnLead(type, value, fields)?.imageId;
  return imageId ? [{ reference: formatAssetReference("image"), id: imageId }] : [];
}

export function collectCmsColumnReferences(values: readonly unknown[]) {
  const assetIds = new Set<string>();
  const resources = new Map<string, Set<string>>();
  const linkIds = new Set<string>();
  const modules = new Map<string, Set<string>>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (
      typeof record.reference === "string" &&
      typeof record.id === "string" &&
      uuidPattern.test(record.id)
    ) {
      const parsed = parseCmsReference(record.reference);
      if (parsed) columnReferenceWriters[parsed.kind](record.id, parsed, { assetIds, resources, modules });
    }
    for (const child of Object.values(record)) walk(child);
  };
  for (const value of values) walk(value);
  return {
    assetIds: [...assetIds],
    resources: Object.fromEntries([...resources].map(([name, ids]) => [name, [...ids].sort()])),
    linkIds: [...linkIds],
    modules: [...modules].flatMap(([reference, ids]) =>
      [...ids].map((id) => ({ reference, id })),
    ),
  };
}

export function mergePresentationColumnImages(
  items: readonly Readonly<{
    presentation: Readonly<{
      image?: Readonly<{ assetId: string; url?: string }>;
    }>;
  }>[],
  images: ReadonlyMap<string, string>,
) {
  const next = new Map(images);
  for (const item of items) {
    const image = item.presentation.image;
    if (image?.url) next.set(`${formatAssetReference("image")}:${image.assetId}`, image.url);
  }
  return next;
}

export function useCmsColumnLabels(values: readonly unknown[]) {
  requestAppForm();
  const { ready } = useAppFormPublication();
  const collected = useMemo(
    () => collectCmsColumnReferences(values),
    [ready, values],
  );
  const client = useQueryClient();
  const site = useCmsSite();
  const resolvedSiteId = site.activeSiteId;
  const assets = useResolvedCmsAssets(collected.assetIds);
  const resourceLabels = useQuery({
    queryKey: ["cms-column-resources", resolvedSiteId, collected.resources, ready],
    queryFn: () => resolveCmsColumnResourceLabels(client, resolvedSiteId, collected.resources),
    enabled: ready && Boolean(resolvedSiteId) && Object.values(collected.resources).some((ids) => ids.length > 0),
  });
  const links = useResolvedCmsLinks(collected.linkIds);
  const entries = useResolvedCmsModuleEntries(collected.modules);
  const nestedSiteLinkIds = useMemo(
    () => [...entries.data.values()].flatMap((entry) => entry.entryLink && isCmsLinkStored(entry.entryLink) && cmsStoredLinkRole(entry.entryLink.reference) === "asset" ? [entry.entryLink.id] : []),
    [entries.data],
  );
  const nestedModuleRefs = useMemo(
    () => [...entries.data.values()].flatMap((entry) => {
      const link = entry.entryLink;
      if (!link || !isCmsLinkStored(link) || cmsStoredLinkRole(link.reference) === "asset") return [];
      const moduleKey = moduleKeyFromReference(link.reference);
      return moduleKey ? [{ reference: moduleKey, id: link.id }] : [];
    }),
    [entries.data],
  );
  const nestedLinks = useResolvedCmsLinks(nestedSiteLinkIds);
  const nestedEntries = useResolvedCmsModuleEntries(nestedModuleRefs);
  return useMemo(() => {
    const labels = new Map<string, string>();
    const images = new Map<string, string>();
    const resolvedAssets = new Map<string, CmsResolvedEditorResource>();
    for (const asset of assets.data ?? []) {
      if (asset.kind !== "cmsAsset") continue;
      // File fields keep reference asset.file even when the resource type is image, audio, or video.
      const reference = formatAssetReference(asset.type);
      const fileReference = formatAssetReference("file");
      resolvedAssets.set(asset.id, asset);
      resolvedAssets.set(`${reference}:${asset.id}`, asset);
      resolvedAssets.set(`${fileReference}:${asset.id}`, asset);
      const name = asset.name?.trim() ?? "";
      if (name) {
        labels.set(`${reference}:${asset.id}`, name);
        labels.set(`${fileReference}:${asset.id}`, name);
      }
      const thumbnail = cmsAssetColumnThumbnail(asset);
      if (thumbnail) {
        images.set(`${reference}:${asset.id}`, thumbnail);
        images.set(`${fileReference}:${asset.id}`, thumbnail);
      }
    }
    const previews = new Map<string, CmsColumnLinkPreview>();
    for (const [resource, rows] of resourceLabels.data ?? []) {
      for (const [id, row] of rows) {
        const key = `${resource}:${id}`;
        const title = row.label.trim();
        if (title && title !== id) labels.set(key, title);
        if ((title && title !== id) || row.detail) {
          previews.set(key, {
            ...(title && title !== id ? { title } : {}),
            ...(row.detail ? { detail: row.detail } : {}),
          });
        }
      }
    }
    for (const [id, link] of links.data) {
      const title = link.title?.trim() ?? "";
      const href = link.href?.trim() ?? "";
      const key = `${formatAssetReference(link.type)}:${id}`;
      if (title) labels.set(key, title);
      if (title || href) {
        previews.set(key, {
          ...(title ? { title } : {}),
          ...(href ? { href } : {}),
        });
      }
    }
    for (const entry of entries.data.values()) {
      const key = `module.${entry.reference}:${entry.id}`;
      const parts = cmsEntryLinkParts(entry.entryLink, nestedLinks.data, nestedEntries.data);
      if (entry.label) labels.set(key, entry.label);
      if (entry.label || entry.href || entry.remark || entry.image?.url || parts.length) {
        previews.set(key, {
          ...(entry.label ? { title: entry.label } : {}),
          ...(entry.href ? { href: entry.href } : {}),
          ...(entry.remark ? { remark: entry.remark } : {}),
          ...(entry.image?.url ? { image: entry.image.url } : {}),
          ...(parts.length ? { parts } : {}),
        });
      }
    }
    return { labels, images, previews, assets: resolvedAssets };
  }, [assets.data, entries.data, links.data, nestedEntries.data, nestedLinks.data, resourceLabels.data]);
}

export type CmsColumnLinkPreview = Readonly<{
  title?: string;
  href?: string;
  image?: string;
  parts?: readonly string[];
  /** Module columns. The address line is href, otherwise the module key, then remark and link parts. */
  remark?: string;
  /** Survey columns, and asset columns before the resource resolves. */
  detail?: string;
}>;
