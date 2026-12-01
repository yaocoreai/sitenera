import { t, msg } from "@admin/common/i18n";
import type { CmsSite } from '@admin/api/modules/cms-site';
import { publicRecordHref } from '@admin/features/cms/site/lib/public-url';
import { formatAssetReference, isCmsAssetRef, type CmsAssetType } from '@admin/features/cms/form/editor-document';
import { cmsSiteFileContentKinds, cmsSiteFileKindFacts, type CmsSiteFileContentKind } from '../../contract/site-file.ts';

export { cmsSiteFileContentKinds };

export const SITE_FILE_MENU_NODE_KEY = 'site-file-management';
export const SITE_FILE_CREATE_ACTION = 'site.file.management.create';
export const SITE_FILE_UPDATE_ACTION = 'site.file.management.update';
export const SITE_FILE_DELETE_ACTION = 'site.file.management.delete';
export const SITE_FILE_SITE_WIDE_SCOPE = '__site_wide__';

export type SiteFileRow =
  any;
export type SiteRow = CmsSite;
export const siteFileAssetKind = "file" satisfies CmsAssetType;
export const siteFileAssetReference = formatAssetReference(siteFileAssetKind);
export type SiteFileAssetRef = Readonly<{ reference: typeof siteFileAssetReference; id: string }>;
export type SiteFileContentKind = CmsSiteFileContentKind;
export type SiteFileFormValues = {
  domainId: string;
  path: string;
  contentType: SiteFileContentKind;
  mediaType: string;
  text: string;
  file: SiteFileAssetRef | null;
  url: string;
};

export const createEmptySiteFileFormValues = (): SiteFileFormValues => ({
  domainId: SITE_FILE_SITE_WIDE_SCOPE,
  path: '',
  contentType: 'text',
  mediaType: '',
  text: '',
  file: null,
  url: '',
});

export const siteFileAssetRef = (assetId: string): SiteFileAssetRef => ({
  reference: siteFileAssetReference,
  id: assetId,
});

export function isSiteFileAssetRef(value: unknown): value is SiteFileAssetRef {
  return isCmsAssetRef(value) && value.reference === siteFileAssetReference;
}

export function siteFileContentKind(
  content: SiteFileRow['content'],
): SiteFileContentKind {
  return isSiteFileAssetRef(content) ? 'asset' : content.type;
}

export const siteFileTypeLabels = {
  text: msg('Text content'),
  asset: msg('Asset file'),
  url: msg('External URL'),
} as const satisfies Record<SiteFileContentKind, string>;

export const siteFileContentOptions = cmsSiteFileContentKinds.map((value) => ({
  label: siteFileTypeLabels[value],
  value,
}));

export const siteFileContentFilters = ["all", ...cmsSiteFileContentKinds] as const;
type SiteFileContentFilter = (typeof siteFileContentFilters)[number];
type SiteFileFiltersCoverKinds = Exclude<SiteFileContentFilter, "all"> extends SiteFileContentKind
  ? SiteFileContentKind extends Exclude<SiteFileContentFilter, "all"> ? true : never
  : never;
const siteFileFiltersCoverKinds: SiteFileFiltersCoverKinds = true;
void siteFileFiltersCoverKinds;

export const siteFileFilterOptions = [
  { label: msg("All content"), value: "all" as const },
  ...siteFileContentOptions,
];

export const siteFileMediaTypes = [
  'text/plain; charset=utf-8',
  'text/html; charset=utf-8',
  'text/css; charset=utf-8',
  'text/javascript; charset=utf-8',
  'text/csv; charset=utf-8',
  'text/markdown; charset=utf-8',
  'application/json; charset=utf-8',
  'application/manifest+json; charset=utf-8',
  'application/xml; charset=utf-8',
  'image/svg+xml',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/x-icon',
  'application/pdf',
  'application/octet-stream',
  'font/woff',
  'font/woff2',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/wav',
] as const;

export function matchesSiteFileContentFilter(
  content: SiteFileRow['content'],
  filter: SiteFileContentFilter,
) {
  return filter === 'all' || siteFileContentKind(content) === filter;
}

const siteFileSearchBodies = {
  text: (content: { text?: string }) => content.text ?? "",
  url: (content: { url?: string }) => content.url ?? "",
  asset: (content: { id?: string }) => content.id ?? "",
} satisfies Record<SiteFileContentKind, (content: { text?: string; url?: string; id?: string }) => string>;

export function siteFileContentSearchText(file: SiteFileRow) {
  const content = file.content;
  const kind = siteFileContentKind(content);
  const body = Object.hasOwn(siteFileSearchBodies, kind) ? siteFileSearchBodies[kind](content) : content.url ?? "";
  return [kind, siteFileTypeLabels[kind], typeof file.contentType === 'string' ? file.contentType : '', body].filter(Boolean).join('\n');
}

export const buildSiteFileFormValues = (
  siteFile?: SiteFileRow,
): SiteFileFormValues => {
  if (!siteFile) return createEmptySiteFileFormValues();
  const content = siteFile.content;
  const kind = siteFileContentKind(content);
  const fields = Object.hasOwn(siteFileFormFields, kind) ? siteFileFormFields[kind](content) : { text: "", url: "", file: null };
  return {
    domainId: siteFile.domainId ?? SITE_FILE_SITE_WIDE_SCOPE,
    path: siteFile.path,
    contentType: kind,
    mediaType: typeof siteFile.contentType === 'string' ? siteFile.contentType : '',
    ...fields,
  };
};

const siteFileFormFields = {
  text: (content: { text?: string }) => ({ text: content.text ?? "", url: "", file: null }),
  url: (content: { url?: string }) => ({ text: "", url: content.url ?? "", file: null }),
  asset: (content: { id?: string; reference?: string }) => ({ text: "", url: "", file: isSiteFileAssetRef(content) ? content : null }),
} satisfies Record<SiteFileContentKind, (content: { text?: string; url?: string; id?: string; reference?: string }) => { text: string; url: string; file: SiteFileAssetRef | null }>;

function siteFileStoredContentType(kind: SiteFileContentKind, values: SiteFileFormValues) {
  return cmsSiteFileKindFacts[kind].storesContentType ? values.mediaType.trim() : null;
}

const siteFilePayloads = {
  text: (values: SiteFileFormValues) => ({ contentType: siteFileStoredContentType("text", values), content: { type: "text" as const, text: values.text } }),
  url: (values: SiteFileFormValues) => ({ contentType: siteFileStoredContentType("url", values), content: { type: "url" as const, url: values.url.trim() } }),
  asset: (values: SiteFileFormValues) => ({ contentType: siteFileStoredContentType("asset", values), content: values.file! }),
} satisfies Record<SiteFileContentKind, (values: SiteFileFormValues) => { contentType: string | null; content: SiteFileFormValues["file"] | { type: "text"; text: string } | { type: "url"; url: string } }>;

const siteFileRequirements = {
  text: { requireFile: false, requireUrl: false },
  asset: { requireFile: true, requireUrl: false },
  url: { requireFile: false, requireUrl: true },
} as const satisfies Record<SiteFileContentKind, { readonly requireFile: boolean; readonly requireUrl: boolean }>;

type SiteFileFormRule = {
  mediaType: boolean;
  allowRobots: boolean;
  requireFile: boolean;
  requireUrl: boolean;
};

const siteFileFormRules = {} as Record<SiteFileContentKind, SiteFileFormRule>;
for (const kind of cmsSiteFileContentKinds) {
  const fact = cmsSiteFileKindFacts[kind];
  siteFileFormRules[kind] = {
    mediaType: fact.storesContentType,
    allowRobots: fact.allowsRobots,
    requireFile: siteFileRequirements[kind].requireFile,
    requireUrl: siteFileRequirements[kind].requireUrl,
  };
}

export function siteFileFormIssues(values: Pick<SiteFileFormValues, "contentType" | "path" | "mediaType" | "file" | "url">) {
  const rules = siteFileFormRules[values.contentType];
  const issues: Array<{ path: "contentType" | "file" | "mediaType" | "url"; message: string }> = [];
  if (values.path.trim().startsWith("/") && normalizedSiteFilePath(values.path).toLowerCase() === "/robots.txt" && !rules.allowRobots) {
    issues.push({ path: "contentType", message: "robots.txt must use text content" });
  }
  if (rules.requireFile && !values.file) issues.push({ path: "file", message: msg("Select a CMS Asset") });
  if (rules.mediaType && !/^[^/\s]+\/[^/\s]+/.test(values.mediaType)) {
    issues.push({ path: "mediaType", message: msg("Select a content type") });
  }
  if (rules.requireUrl) {
    try {
      const url = new URL(values.url.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported");
    } catch {
      issues.push({ path: "url", message: msg("Enter an HTTP(S) URL") });
    }
  }
  return issues;
}

export const buildSiteFilePayload = (values: SiteFileFormValues) => ({
  domainId: values.domainId === SITE_FILE_SITE_WIDE_SCOPE ? undefined : values.domainId,
  path: normalizedSiteFilePath(values.path),
  ...siteFilePayloads[values.contentType](values),
});

const siteFilePathPattern = /^\/(?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:\/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)*(?:\.[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)?)?$/;

export function normalizedSiteFilePath(path: string) {
  const trimmed = path.trim();
  const rooted = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const collapsed = rooted.replace(/\/{2,}/g, '/');
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
}

export function isSiteFilePath(path: string) {
  const trimmed = path.trim();
  if (!trimmed.startsWith('/')) return false;
  const normalized = normalizedSiteFilePath(trimmed);
  return normalized.length <= 512 && siteFilePathPattern.test(normalized);
}

export function siteFilePathError(path: string) {
  const trimmed = path.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith('/')) return msg('Path must start with /');
  if (normalizedSiteFilePath(trimmed).length > 512) return msg('Path must be 512 characters or less');
  if (isReservedSiteFilePath(trimmed)) return msg('This path is reserved for a Web-generated document');
  if (!isSiteFilePath(trimmed)) return msg('Use English letters, numbers, and hyphens in each path segment');
  return undefined;
}

export function siteFilePublicHref(site: SiteRow, file: Pick<SiteFileRow, 'domainId' | 'path'>) {
  if (typeof file.path !== 'string' || !file.path.startsWith('/')) return undefined;
  const host = file.domainId
    ? site.domains.find((domain) => domain.id === file.domainId)?.host
    : undefined;
  if (file.domainId && !host) return undefined;
  return publicRecordHref(file.path, site, host);
}

export const isReservedSiteFilePath = (path: string) => {
  const normalized = normalizedSiteFilePath(path).toLowerCase();
  return /^\/sitemap[^/]*\.xml$/.test(normalized)
    || normalized === '/manifest.webmanifest'
    || normalized === '/browserconfig.xml';
};

export const toErrorMessage = (error: unknown, fallback: string) => error instanceof Error ? t(error.message) : t(fallback);
