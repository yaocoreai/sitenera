import { log } from "@platform/log/index.ts";
import { createHash } from "node:crypto";
import { waitForCacheLeaseRelease } from "@platform/cache/lease.ts";
import { createQueryMemo, readQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import { isPublishedFilePath, sitemapXml } from "@platform/http/sitemap-xml.ts";
import { isCampaignOnlySearch } from "@platform/http/campaign-search.ts";
import { invalidatePublicFiles, publicFileCacheKey, publicFilesReady, publicFilesVersion, prunePublishedFiles, publishPublicFiles, readPublishedFile, type PublicFileStorage } from "./published-files.ts";
import { pageSnapshotVersionKeys, readCandidatePageSnapshot, readPageSnapshot, readPageSnapshotBatch } from "./snapshot.ts";
import { createLazyResource } from "../../../common/capability/index.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { readListIds, readQueryModule } from "../entry/list-cache.ts";
import { cmsModuleKindShowsVisibility } from "../contract/module-kind.ts";
import type { CmsAnalyticsConsentRequirement } from "@service/features/cms/contract/analytics-consent.ts";
import type { CmsPublicCacheMode } from "@service/features/cms/contract/public-cache.ts";
import type { MerchantDocument } from "@service/features/cms/contract/merchant-xml.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { ServiceMode } from "../../../common/app/context.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { publicStorageFileUrl } from "../../../common/storage/service.ts";
import { findPublicMountedStorageEntry } from "../../../common/storage/service.ts";
import { assetProvider, assetResourceDriverAddress, siteStorageMountKey } from "../asset/providers.ts";
import { hasHeaderBreak, isSameSitePath, joinRoutePath } from "../public-path.ts";
import { cmsConfigFrom, cmsInjectionConfigKey, cmsSiteOwnerId, cmsSiteConsentConfigKey, cmsSiteSeoConfigKey, parseSiteSeoDocument, readConsentRecord, readDomainsRecord, readManifestRecord, readSiteAndDomains, readSiteRecord, readVersioned, type DomainDocument, type InjectionBody, type SiteDocument } from "../site/document.ts";
import { canonicalDomainPath, expandDomainTemplate, domainQuery, readSavedDomainTemplate, reverseDomainTemplate } from "../domain-template.ts";
import { normalizeDomainHost } from "../domain-host.ts";
import { localizedPageContent } from "../theme/localized-page.ts";
import { readPageContentLocale, readPreviewTicket, verifyEditorTicket } from "../theme/service.ts";
import { errorTemplateKey } from "@service/features/cms/contract/error-template.ts";
import { paginationFormat, paginationPath } from "@platform/http/pagination-url.ts";
import { documentGenerationKey, entryDocumentGenerationKey, htmlDocumentGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, publicHostCacheKey, translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { publicLocalePathPrefix } from "@platform/http/public-locale-path.ts";
export { publicHostCacheKey } from "@platform/http/cache-control.ts";
import { paginationCopy, paginationSeoKey } from "../seo/pagination.ts";
import { cmsModuleKindsWithPages } from "@service/features/cms/contract/module-kind.ts";
import { canonicalPolicyPublishesValue, canonicalPolicyRedirectsValue } from "@service/features/cms/contract/canonical-policy.ts";
import type { SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import { hostLocaleAlternates, localeAlternates, publicLocalePath } from "@service/features/cms/contract/locale-url.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase } from "../theme/details.ts";
import { activeEntryPageIds, readEntryForPage } from "../entry/entity-lookup.ts";
import { entryStorageFromRow } from "../entry/entity-layout.ts";
import { createModuleCatalogReader, moduleCatalogKey, refreshModuleCatalog, type ModuleCatalogReader } from "../module/service.ts";
import { siteFileContent, siteFilePublicAction, type CmsSiteFileContent } from "../file/content.ts";
import { CmsValidationError } from "../shared.ts";
import { readFirstOperationalIndependentHost } from "../site/service.ts";
import { formatAssetReference } from "../value/resource-ref.ts";
import { overlayLocalizedFields, presentFields, readFields, translatedDocument, translatePageDocuments, type FieldOwner } from "./fields.ts";
import { collectKnownFieldRefs, collectRefs } from "./ref-scan.ts";
import { resolvePublicRefs, type PublicRefs } from "./ref-type.ts";
import { prefetchReferenceCache } from "./ref-prefetch.ts";
import { writeRefCache } from "./ref-cache.ts";
import { cmsTypeCatalog } from "../type-registry.ts";
import { type CachedEntry, type CachedSeoLocale, type ReferenceEntryReads, entryPageCacheKey, pageCacheKey, pageLocaleCacheKey, readColdSeoLocales, readEntryPageRecord, readModuleEntryRecords, readPageRecord, readSeoLocaleRecord, readSeoNoindexLocales, readSeoPageRecord, rememberPageRecord, seoLocaleCacheKey, seoNoindexCacheKey, seoPageCacheKey } from "./record-cache.ts";

import { readPageAncestors, type PageAncestor } from "./ancestors.ts";

export { joinRoutePath };
export { readCachedRecords, type CmsRefContext, type CmsRefKey, type CmsRefResolver, type CmsResolvedRef } from "./ref-type.ts";

function cmsTypes() {
  return cmsTypeCatalog();
}
import { enqueueCacheKey, singleflight } from "../../../common/cache/service.ts";
import { consentVisit, type ConsentPlace } from "../consent/service.ts";
import { merchantFeedHost, merchantModuleKey, readMerchantFeed } from "../merchant/feed.ts";

const sitemapUrlLimit = 50_000;
const sitemapByteLimit = 50 * 1024 * 1024;
const publicScanCacheTtl = 60;
const expiringFlights = new WeakMap<Cache, Map<string, Promise<unknown>>>();

export type PublicPageCache = CmsPublicCacheMode;

type Envelope = Readonly<{
  siteId?: string;
  locale?: string;
  localePrefixed?: boolean;
  cache: PublicPageCache;
  translationComplete: boolean;
  translationGeneration?: string | null;
  /** Set only after the preview ticket is accepted. Query params alone are not a preview. */
  preview?: true;
  previewTicket?: string;
  clearSiteCache?: true;
  varyReferer?: true;
}>;

export type PublicPagePayload =
  | (Envelope & Readonly<{
      kind: "error";
      status: 404 | 503;
      reason: string;
      analytics?: Readonly<{ enabled: boolean; consent: CmsAnalyticsConsentRequirement }>;
      consent?: JsonValue | null;
      consentVisit?: ReturnType<typeof consentVisit>;
      consentVersion?: number;
      templateKey?: string;
      template?: JsonValue;
      themeId?: string;
      layout?: JsonValue;
      injections?: readonly JsonValue[];
      fields?: Readonly<Record<string, Readonly<Record<string, JsonValue | JsonValue[]>>>>;
      refs?: PublicRefs;
      defaultLocale?: string;
      supportedLocales?: readonly string[];
      localeRouting?: SiteLocaleRouting;
      localeHosts?: readonly Readonly<{ locale: string; host: string }>[];
      domainLocale?: string | null;
    }>)
  | (Envelope & Readonly<{ kind: "redirect"; status: number; location: string }>)
  | (Envelope & Readonly<{ kind: "file"; status: 200; path: string; contentType: string; body?: string; read?: Readonly<{ address: string }> }>)
  | (Envelope & Readonly<{ kind: "robots"; status: 200; body: string }>)
  | (Envelope & Readonly<{ kind: "sitemap"; status: 200; document: SitemapDocument; body?: string }>)
  | (Envelope & Readonly<{ kind: "merchant"; status: 200; document: MerchantDocument }>)
  | (Envelope & Readonly<{ kind: "manifest"; status: 200; path: string; contentType: string; document: JsonValue; fields: Readonly<Record<string, JsonValue>>; refs?: PublicRefs }>)
  | (Envelope & Readonly<{
      kind: "page";
      status: 200;
      templateKey: string;
      themeId: string;
      moduleId: string;
      moduleKey: string;
      moduleName: string;
      moduleRoutePrefix: string;
      ancestors: readonly PageAncestor[];
      childList: { moduleId: string; moduleKey: string; ids: readonly string[] } | null;
      modules: readonly Readonly<{
        id: string; key: string; name: string; routePrefix: string; parentKey: string | null;
        listCreatedAt?: "asc" | "desc";
        categoryLists?: readonly { key: string; field: string }[];
      }>[];
      entryId: string;
      entryCreatedAt?: string;
      pageId: string;
      path: string;
      layout: JsonValue;
      template: JsonValue;
      page: JsonValue;
      fields: Readonly<Record<string, Readonly<Record<string, JsonValue | JsonValue[]>>>>;
      refs: PublicRefs;
      consent: JsonValue | null;
      consentVisit: ReturnType<typeof consentVisit>;
      analytics: Readonly<{ enabled: boolean; consent: CmsAnalyticsConsentRequirement }>;
      injections: readonly JsonValue[];
      seo: JsonValue | null;
      seoFields: Readonly<Record<string, unknown>>;
      seoNoindex: boolean;
      seoNoindexLocales: readonly string[];
      parent: JsonValue | null;
      defaultLocale: string;
      defaultCurrency: string;
      supportedLocales: readonly string[];
      localeRouting: SiteLocaleRouting;
      localeHosts: readonly Readonly<{ locale: string; host: string }>[];
      domainLocale: string | null;
    }>);

export type SitemapDocument =
  | Readonly<{ type: "index"; urls: readonly string[] }>
  | Readonly<{ type: "urlset"; urls: readonly SitemapUrl[] }>;

type SitemapUrl = Readonly<{
  loc: string;
  lastmod?: string;
  alternates: readonly Readonly<{ hreflang: string; href: string }>[];
}>;

export type PublicPageInput = Readonly<{
  host: string;
  path: string;
  origin?: string;
  search?: string;
  referer?: string;
  preview?: string;
  ticket?: string;
  probe?: "recovery" | "pagination";
  reason?: "file" | "no-page" | "pagination";
}>;

export type PreviewRefsInput = Readonly<{
  host: string;
  ticket: string;
  webOrigin: string;
  locale?: string;
  documents: readonly unknown[];
}>;

type HostRow = Readonly<{
  localeGeneration?: string | null;
  documentLocale?: string | null;
  domainId: string;
  siteId: string;
  host: string;
  domainLocale: string | null;
  canonicalPolicy: string;
  redirectTo: string | null;
  redirectStatus: number | null;
  recoveryEnabled: boolean;
  pendingRecoveryTemplates: readonly string[];
  recoverySources: readonly { host: string; redirectTo: string }[];
  siteStatus: string;
  defaultLocale: string;
  defaultCurrency: string;
  supportedLocales: readonly string[];
  localeRouting: SiteLocaleRouting;
  localeHosts: readonly Readonly<{ locale: string; host: string }>[];
  publishedThemeId: string | null;
  themeId: string | null;
}>;

type PublicPageTranslation = Translation | (() => Promise<Translation | undefined>);
type RoutingLayout = Readonly<{
  theme: NonNullable<Awaited<ReturnType<typeof readTheme>>>;
  generation: string | null;
  publishedCacheMiss: boolean;
}>;

async function openPublicTranslation(source: PublicPageTranslation | undefined, host: HostRow, locale: string) {
  if (typeof source !== "function") return source;
  return locale === host.defaultLocale ? undefined : source();
}

type PublicPageDatabase = Database | (() => Promise<Database>);

function pageDatabase(source: PublicPageDatabase) {
  return typeof source === "function" ? source() : source;
}

export function createPublicPageService(source: PublicPageDatabase, cache?: Cache, translation?: PublicPageTranslation, options?: Readonly<{
  mode?: ServiceMode;
  themeKey?: string;
  publicStorageBase?: string;
  snapshots?: boolean;
  rebuildSnapshots?: boolean;
  publicFileStorage?: () => Promise<PublicFileStorage>;
  homepageSnapshots?: "read" | "publish";
}>) {
  const database = typeof source === "function" ? createLazyResource("CMS page database", source) : source;
  return {
    get: async function get(input: PublicPageInput, place?: ConsentPlace, signal?: AbortSignal): Promise<PublicPagePayload> {
      signal?.throwIfAborted();
      const memo = readQueryMemo();
      if (!memo) return withQueryMemo(createQueryMemo(), () => get(input, place, signal));
      memo.translationGenerations = undefined;
      const host = normalizeDomainHost(input.host.trim());
      let path = normalizePath(input.path);
      if (input.reason && input.reason !== "pagination") return errorPayload(await pageDatabase(database), cache, 404, input.reason, "skip");
      const openedTicket = cache && input.ticket ? await readPreviewTicket(cache, input.ticket) : undefined;
      const domainHost = options?.mode === "development" ? await readFirstOperationalIndependentHost(await pageDatabase(database), cache) : host;
      const publishedFileRequest = options?.publicFileStorage && isPublishedFilePath(path) &&
        !input.ticket && !input.probe && !input.reason && !input.search && !input.referer && domainHost === host;
      const snapshotSearch = !input.search || isCampaignOnlySearch(new URLSearchParams(input.search));
      const fileRouting = publishedFileRequest && cache && !cache.readsKeysIndividually && domainHost
        ? await cache.getMany([publicHostCacheKey(domainHost), localeRoutingCacheGenerationKey, filePathCatalogKey(), redirectCatalogKey()]).catch(() => undefined)
        : undefined;
      let routingLayout: RoutingLayout | undefined;
      const captureLayout = options?.snapshots && !memo.documentCandidate && domainHost === host && !input.ticket && !input.probe &&
        !input.reason && snapshotSearch && !input.referer && !isPublicDocumentPath(path)
        ? (layout: RoutingLayout) => { routingLayout = layout; }
        : undefined;
      let hostRow = domainHost ? await readHost(database, cache, domainHost, fileRouting, captureLayout) : undefined;
      signal?.throwIfAborted();
      if (!hostRow && (openedTicket || await editorTicketAllowsPreviewHost(cache, options?.themeKey, input.ticket, input.origin))) {
        const fallback = await readFirstOperationalIndependentHost(await pageDatabase(database), cache);
        hostRow = fallback ? await readHost(database, cache, fallback) : undefined;
      }
      if (!hostRow) return errorPayload(await pageDatabase(database), cache, 404, "no-domain", "skip");
      const preview = await acceptPreview(database, cache, hostRow, input.ticket, openedTicket);
      signal?.throwIfAborted();
      const origin = requestOrigin(input.origin, hostRow.host);
      const publicCache: PublicPageCache = host !== hostRow.host ? "no-store" : "public";
      const translationGenerations = new Map<string, string | null>();
      const present = (payload: PublicPagePayload) => {
        const recovered = host === hostRow.host ? presentDomainRecovery(payload, hostRow, input) : payload;
        const generation = recovered.locale ? translationGenerations.get(recovered.locale) : undefined;
        return generation === undefined ? recovered : { ...recovered, translationGeneration: generation };
      };
      const publishedThemeId = hostRow.themeId;
      const themeId = preview.themeId ?? publishedThemeId;
      if (!themeId) return present(await errorPayload(await pageDatabase(database), cache, 404, "theme-missing", "skip", hostRow, undefined, false, preview.noStore, { place }));
      if (hostRow.siteStatus !== "active") {
        if (!publishedThemeId) return present(await errorPayload(await pageDatabase(database), cache, 404, "theme-missing", "skip", hostRow, undefined, false, false, { place }));
        return present(await errorPayload(await pageDatabase(database), cache, 503, "site-disabled", "skip", hostRow, undefined, false, false, { themeId: publishedThemeId, translation, publicStorageBase: options?.publicStorageBase, place }));
      }
      if (canonicalPolicyRedirectsValue(hostRow.canonicalPolicy) && hostRow.redirectTo) {
        return {
          kind: "redirect",
          status: hostRow.redirectStatus === 301 ? 301 : 302,
          location: expandDomainTemplate(hostRow.redirectTo, path, input.search),
          siteId: hostRow.siteId,
          locale: unprefixedLocale(hostRow),
          cache: hostRow.redirectStatus !== 301 || input.search ? "no-store" : publicCache,
          translationComplete: true,
        };
      }
      const recoveryRedirect = host === hostRow.host && !preview.ticket ? domainRecoveryRedirect(hostRow, input, path) : undefined;
      if (recoveryRedirect) return recoveryRedirect;
      const restored = host === hostRow.host && hostRow.recoveryEnabled && hasRestoreQuery(input.search);
      if (restored) path = canonicalDomainPath(path);
      if (input.probe === "recovery" && !restored) {
        return {
          kind: "error",
          status: 404,
          reason: "no-page",
          cache: "skip",
          siteId: hostRow.siteId,
          locale: unprefixedLocale(hostRow),
          translationComplete: true,
        };
      }
      const directLocale = unprefixedLocale(hostRow);
      const visitorLocale = resolveLocale(path, hostRow);
      const canonicalPath = visitorLocale.prefixed && visitorLocale.locale === directLocale
        ? publicLocalePath(visitorLocale.path, visitorLocale.locale, directLocale)
        : path;
      const canonicalRedirect = !restored && canonicalPath !== path;
      const languages = publicCache === "public" && !preview.noStore && !input.probe
        ? [...new Set([visitorLocale.locale, directLocale])]
        : [];
      const candidate = memo.documentCandidate;
      const generationKeys = languages.map(translationLocaleGenerationKey);
      const catalogKeys = cache && !cache.readsKeysIndividually && !restored && !canonicalRedirect && input.reason !== "pagination"
        ? [filePathCatalogKey(), redirectCatalogKey()]
        : [];
      const snapshotEligible = options?.snapshots && publicCache === "public" && !preview.noStore && !input.ticket &&
        !input.probe && !input.reason && snapshotSearch && !input.referer && !restored && !canonicalRedirect && !isPublicDocumentPath(path);
      const canReadSnapshot = snapshotEligible && !candidate;
      const canShareCandidate = snapshotEligible && candidate?.locale === visitorLocale.locale;
      const snapshotAddress = canReadSnapshot || canShareCandidate
        ? { host, path, locale: visitorLocale.locale, themeId, storageBase: options?.publicStorageBase } : undefined;
      const snapshotKeys = snapshotAddress && catalogKeys.length
        ? pageSnapshotVersionKeys(host, path, visitorLocale.locale) : undefined;
      const versionOffset = generationKeys.length + catalogKeys.length;
      const batchKeys = [...generationKeys, ...catalogKeys, ...(snapshotKeys ?? [])];
      const cachedBatch = canReadSnapshot && cache?.getVersionedSnapshot && snapshotAddress && snapshotKeys
        ? await readPageSnapshotBatch(cache, snapshotAddress, batchKeys, versionOffset).catch(() => undefined)
        : undefined;
      const cached = cache && catalogKeys.length && !fileRouting
        ? cachedBatch?.values ?? await cache.getMany(batchKeys).catch(() => undefined)
        : undefined;
      const readGenerations = () => cache && generationKeys.length ? cache.getMany(generationKeys).catch(() => []) : [];
      const rememberGenerations = (values: readonly (string | null)[]) => {
        for (const [index, locale] of languages.entries()) {
          const generation = candidate?.locale === locale ? candidate.generation : values[index];
          if (generation !== undefined) translationGenerations.set(locale, generation);
        }
      };
      if (!fileRouting) rememberGenerations(cached ?? await readGenerations());
      memo.translationGenerations = translationGenerations;
      const publishedContext = { themeId, translation, publicStorageBase: options?.publicStorageBase, place };
      if (input.reason === "pagination") {
        return present(await errorPayload(await pageDatabase(database), cache, 404, "no-page", "no-store", hostRow, visitorLocale.locale,
          visitorLocale.prefixed, preview.noStore, publishedContext));
      }
      if (canonicalRedirect) {
        return present({
          kind: "redirect",
          status: 301,
          location: withSearch(canonicalPath, input.search),
          siteId: hostRow.siteId,
          locale: visitorLocale.locale,
          cache: redirectCache(publicCache, input.search),
          translationComplete: true,
        });
      }
      const filePaths = fileRouting ? fileRouting[2] : cached?.[generationKeys.length];
      const redirects = fileRouting ? fileRouting[3] : cached?.[generationKeys.length + 1];
      const coldCatalogs = canReadSnapshot && filePaths === null && redirects === null;
      const catalogReads = coldCatalogs && !cache?.putIfAbsent ? await pageDatabase(database) : undefined;
      const batchReads = catalogReads?.batchConcurrentReads?.();
      const scopedReads = batchReads ?? catalogReads;
      const prefetchedModules = batchReads ? cache?.get(moduleCatalogKey()).catch(() => undefined) : undefined;
      const pendingRedirect = coldCatalogs ? readRedirect(scopedReads ?? database, cache, hostRow.siteId, path, hostRow.host, redirects) : undefined;
      void pendingRedirect?.catch(() => undefined);
      const file = await readSiteFile(scopedReads ?? database, cache, hostRow.siteId, hostRow.domainId, path, filePaths);
      if (file) {
        if (fileRouting) rememberGenerations(await readGenerations());
        if (file.content) {
          const rendered = await renderFile(await pageDatabase(database), hostRow, directLocale, path, file.content, file.contentType, publicCache, options?.publicStorageBase);
          if (rendered) return present(rendered);
        }
        return present(await errorPayload(await pageDatabase(database), cache, 404, "file", publicCache, hostRow, directLocale, false, false, { themeId, translation, publicStorageBase: options?.publicStorageBase, place }));
      }
      const redirect = !restored && await (pendingRedirect ?? readRedirect(database, cache, hostRow.siteId, path, hostRow.host, redirects));
      if (redirect && isSameSitePath(redirect.toPath) && !hasHeaderBreak(redirect.toPath)) {
        if (fileRouting) rememberGenerations(await readGenerations());
        return present({
          kind: "redirect",
          status: redirect.statusCode,
          location: withSearch(redirect.toPath, input.search),
          siteId: hostRow.siteId,
          locale: directLocale,
          cache: redirectCache(publicCache, input.search),
          translationComplete: true,
        });
      }
      if (isPublicDocumentPath(path)) {
        const opened = await pageDatabase(database);
        const publishable = isPublishedFilePath(path);
        const storage = publishable && !input.ticket && !input.probe && !input.search && !input.referer && !restored && host === hostRow.host
          ? options?.publicFileStorage : undefined;
        let fileVersion = storage ? await publicFilesVersion(opened).catch(() => undefined) : undefined;
        const prepared = fileRouting && cache && fileVersion
          ? await cache.getMany([publicFileCacheKey(origin, fileVersion, path), ...generationKeys]).catch(() => undefined)
          : undefined;
        if (fileRouting) rememberGenerations(prepared ? prepared.slice(1) : await readGenerations());
        if (storage && fileVersion) {
          const stored = await readStoredPublicDocument(opened, cache, storage, origin, path, hostRow.siteId, visitorLocale.locale, fileVersion, prepared?.[0]).catch(() => undefined);
          if (stored?.payload) return present(stored.payload);
          fileVersion = stored?.version;
        }
        const special = await publicDocument(opened, storage && !fileVersion ? undefined : cache, translation, hostRow, origin, visitorLocale, storage ? "no-store" : publicCache, false, publishedContext, options?.publicStorageBase, fileVersion);
        if (special) return present(special);
      }
      if (input.probe === "pagination" && !await orm(await pageDatabase(database))
        .table("cms_pages")
        .selectRaw("1 as present")
        .whereRaw("route_path=?", visitorLocale.path)
        .first()) {
        return { kind: "error", status: 404, reason: "no-page", cache: "skip", translationComplete: true };
      }
      const editorPreview = !preview.noStore && await editorTicketAllowsPreviewHost(cache, options?.themeKey, input.ticket, input.origin);
      if (editorPreview) memo.translationGenerations = undefined;
      const pageCache: PublicPageCache = preview.noStore || editorPreview ? "no-store" : publicCache;
      const homepageSnapshots = visitorLocale.path === "/" && !options?.rebuildSnapshots ? options?.homepageSnapshots : undefined;
      const snapshot = canReadSnapshot && cache && snapshotAddress && pageCache === "public"
        ? await readPageSnapshot(cache, snapshotAddress, hostRow.localeGeneration,
            snapshotKeys && cached?.slice(versionOffset), cachedBatch, Boolean(homepageSnapshots))
        : undefined;
      signal?.throwIfAborted();
      if (snapshot && snapshot.translationGeneration !== undefined) translationGenerations.set(visitorLocale.locale, snapshot.translationGeneration);
      if (snapshot?.value && !options?.rebuildSnapshots) {
        if (homepageSnapshots === "publish") await snapshot.archive?.(snapshot.value);
        return present({ ...snapshot.value, consentVisit: consentVisit(place, consentVersionValue(snapshot.value.consent)) });
      }
      const read = async (exclusiveSignal?: AbortSignal) => {
        exclusiveSignal?.throwIfAborted();
        const opened = scopedReads ?? await pageDatabase(database);
        const pageReads = !scopedReads && canReadSnapshot ? opened.batchConcurrentReads?.() ?? opened : opened;
        const sharedLayout = snapshot && routingLayout?.theme.id === themeId && routingLayout.generation === snapshot.entryGeneration
          ? routingLayout : undefined;
        const modules = await prefetchedModules;
        return readPage(pageReads, cache, translation, hostRow, visitorLocale.locale, visitorLocale.path, themeId, pageCache, preview.noStore, visitorLocale.prefixed, preview.ticket, place, options?.publicStorageBase, editorPreview, snapshot?.entryGeneration, modules, snapshot?.referenceHintKey(), coldCatalogs, sharedLayout, exclusiveSignal);
      };
      if (candidate && canShareCandidate && pageCache === "public" && snapshotKeys && cached?.length === batchKeys.length) {
        const versions = cached.slice(versionOffset);
        if (versions[1] === hostRow.localeGeneration) {
          const key = JSON.stringify([snapshotAddress, hostRow.domainId, versions, [...translationGenerations]]);
          const page = await readCandidatePageSnapshot(candidate, key, read);
          return present(page.kind === "page" ? { ...page, consentVisit: consentVisit(place, consentVersionValue(page.consent)) } : page);
        }
      }
      if (!snapshot) return present(await read(signal));
      const page = await snapshot.build(read, options?.rebuildSnapshots, readQueryMemo()?.deferPageSnapshotPublication);
      if (homepageSnapshots === "publish") await snapshot.archive?.(page);
      return present(page.kind === "page" ? { ...page, consentVisit: consentVisit(place, consentVersionValue(page.consent)) } : page);
    },
    async previewRefs(input: PreviewRefsInput): Promise<{ refs: PublicRefs }> {
      const opened = await pageDatabase(database);
      const host = normalizeDomainHost(input.host.trim());
      const domainHost = options?.mode === "development" ? await readFirstOperationalIndependentHost(opened, cache) : host;
      let hostRow = domainHost ? await readHost(database, cache, domainHost) : undefined;
      if (!hostRow && options?.mode !== "development") {
        const fallback = await readFirstOperationalIndependentHost(opened, cache);
        hostRow = fallback ? await readHost(database, cache, fallback) : undefined;
      }
      if (!hostRow || !cache) return { refs: {} };
      const editor = await verifyEditorTicket(cache, options?.themeKey, {
        ticket: input.ticket,
        permission: "preview",
        webOrigin: input.webOrigin,
      });
      if (!editor.valid) return { refs: {} };
      const requested = input.locale?.trim().toLowerCase() ?? "";
      const supported = hostRow.supportedLocales.map((item) => item.toLowerCase());
      const locale = requested && supported.includes(requested)
        ? requested
        : unprefixedLocale(hostRow);
      const resolved = await resolvePublicRefs({
        database: opened,
        cache,
        translation: await openPublicTranslation(translation, hostRow, locale),
        host: hostRow,
        locale,
        followEntryPages: false,
        catalog: cmsTypes(),
        ...(options?.publicStorageBase ? { publicStorageBase: options.publicStorageBase } : {}),
        initial: collectRefs(input.documents, cmsTypes().matches),
      });
      return { refs: resolved.refs };
    },
  };
}

async function publicDocument(
  database: Database,
  cache: Cache | undefined,
  translationSource: PublicPageTranslation | undefined,
  host: HostRow,
  origin: string,
  locale: ReturnType<typeof resolveLocale>,
  cacheMode: PublicPageCache,
  acceptedPreview: boolean,
  resources: ErrorTemplateContext,
  publicStorageBase?: string,
  fileVersion?: string,
): Promise<PublicPagePayload | undefined> {
  const requestPath = locale.path;
  if (requestPath === "/.well-known/ard.json") {
    return {
      kind: "file",
      status: 200,
      path: requestPath,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        entries: [{
          identifier: `urn:air:${host.host}:site:sitemap`,
          displayName: "Public sitemap",
          type: "application/xml",
          url: new URL("/sitemap.xml", origin).href,
          representativeQueries: ["Find public pages on this website", "Discover published sections of this website"],
        }],
      }),
      siteId: host.siteId,
      locale: locale.locale,
      cache: cacheMode,
      translationComplete: true,
    };
  }
  if (requestPath === "/robots.txt") {
    return {
      kind: "robots",
      status: 200,
      body: await readRobotsBody(database, origin),
      siteId: host.siteId,
      locale: locale.locale,
      cache: "no-store",
      translationComplete: true,
    };
  }
  if (requestPath === "/llms.txt") return errorPayload(database, cache, 404, "llms", cacheMode, host, locale.locale, locale.prefixed, acceptedPreview, resources);
  if (requestPath === "/manifest.webmanifest" || requestPath === "/browserconfig.xml") {
    return readManifest(database, cache, translationSource, host, locale.locale, requestPath, cacheMode, locale.prefixed, acceptedPreview, resources);
  }
  if (requestPath === "/sitemap.xml") return readSitemapIndex(database, cache, host, origin, locale.locale, cacheMode, fileVersion);
  const sitemapName = sitemapFileName(requestPath);
  if (sitemapName) return readSitemapModule(database, cache, host, origin, locale.locale, sitemapName, cacheMode, acceptedPreview, resources, fileVersion);
  const merchantKey = merchantModuleKey(requestPath);
  if (merchantKey) return readMerchant(database, cache, translationSource, host, origin, locale.locale, merchantKey, cacheMode, acceptedPreview, resources, publicStorageBase);
  return undefined;
}

async function readPage(
  database: Database,
  cache: Cache | undefined,
  translationSource: PublicPageTranslation | undefined,
  host: HostRow,
  locale: string,
  path: string,
  themeId: string,
  cacheMode: PublicPageCache,
  preview: boolean,
  localePrefixed: boolean,
  previewTicket?: string,
  place?: ConsentPlace,
  publicStorageBase?: string,
  editorPreview = false,
  documentGeneration?: string | null,
  prefetchedModules?: string | null,
  referenceHintKey?: string,
  coldCatalogs = false,
  routingLayout?: RoutingLayout,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const moduleCatalog = createModuleCatalogReader(database, cache);
  const route = await findRoute(database, cache, path, true, moduleCatalog, prefetchedModules, signal);
  signal?.throwIfAborted();
  const errorContext = { themeId, translation: translationSource, publicStorageBase, place, moduleCatalog, ...(previewTicket ? { ticket: previewTicket } : {}), ...(editorPreview ? { omitInjections: true as const } : {}) };
  if (!route) return errorPayload(database, cache, 404, "no-page", cacheMode, host, locale, localePrefixed, preview, errorContext);
  const inactivePage = route.pageStatus !== "active" || route.entryStatus !== "active";
  if (route.moduleStatus !== "active" || (inactivePage && !preview && !editorPreview)) {
    return errorPayload(database, cache, 404, "page-disabled", cacheMode, host, locale, localePrefixed, preview, errorContext);
  }
  if (route.templateKey === errorTemplateKey) {
    return errorPayload(database, cache, 404, "no-template", cacheMode, host, locale, localePrefixed, preview, errorContext);
  }
  const layoutCache = themeLayoutCacheKey(host.siteId, themeId);
  const templateCache = themeTemplateCacheKey(host.siteId, themeId, route.templateKey);
  const consentCache = consentCacheKey(host.siteId);
  const injectionsCache = injectionsCacheKey(host.siteId);
  const siteSeoCache = seoCacheKey();
  const omitInjections = preview || editorPreview;
  const localeCache = locale === host.defaultLocale ? undefined : pageLocaleCacheKey(route.pageId, locale);
  const resourceKeys = [
    ...(routingLayout ? [] : [layoutCache]), templateCache, consentCache, siteSeoCache,
    ...(omitInjections ? [] : [injectionsCache]),
    ...(localeCache ? [localeCache] : []),
  ];
  const seoKeys = [
    seoLocaleCacheKey(route.pageId, locale),
    seoNoindexCacheKey(route.pageId),
    seoModuleCatalogKey(),
    seoPageCacheKey(route.pageId),
    ...(localeCache ? [seoLocaleCacheKey(route.pageId, host.defaultLocale)] : []),
  ];
  const cacheKeys = [...resourceKeys, ...seoKeys, readFillCacheKey(consentCache), readFillCacheKey(siteSeoCache)];
  if (referenceHintKey) cacheKeys.push(referenceHintKey);
  const cachedPageResources = cache && !cache.readsKeysIndividually
    ? cache.getMany(cacheKeys).catch(() => [])
    : undefined;
  const references = referenceHintKey && cache && cachedPageResources
    ? prefetchReferenceCache(cache, referenceHintKey, cachedPageResources.then(values => values.at(-1)))
    : undefined;
  const referenceCache = references?.reader ?? cache;
  const recheck = cache && !cache.readsKeysIndividually ? createPageResourceRecheck(cache) : undefined;
  const readPageResource = async <T>(key: string, load: () => Promise<T>) => {
    const values = await cachedPageResources;
    return readCached(cache, key, load, values?.[cacheKeys.indexOf(key)], recheck);
  };
  const readPageSetting = async <T>(key: string, load: () => Promise<T | undefined>) => {
    const values = await cachedPageResources;
    return readCachedSiteSetting(cache, key, load, values?.[cacheKeys.indexOf(key)], values?.[cacheKeys.indexOf(readFillCacheKey(key))], recheck);
  };
  const bothSettingsMissing = cachedPageResources?.then(values =>
    values[cacheKeys.indexOf(consentCache)] === null && values[cacheKeys.indexOf(siteSeoCache)] === null);
  let settings: ReturnType<typeof readPageSettings> | undefined;
  const readSettings = () => settings ??= readPageSettings(database);
  const consentRecord = readPageSetting(consentCache, async () => await bothSettingsMissing
    ? (await readSettings()).consent
    : readConsent(database, host.siteId));
  const siteSeoRecord = readPageSetting(siteSeoCache, async () => await bothSettingsMissing
    ? (await readSettings()).seo
    : readSiteSeoDocument(database));
  const seoRecord = cachedPageResources
    ? cachedPageResources.then(values => readSeo(database, cache, locale, host.defaultLocale, route, siteSeoRecord, values.slice(resourceKeys.length, resourceKeys.length + seoKeys.length)))
    : readSeo(database, cache, locale, host.defaultLocale, route, siteSeoRecord);
  const localeContent = localeCache && cachedPageResources
    ? cachedPageResources.then(values => readPageContentLocale(database, route.pageId, locale, host, cache, values[resourceKeys.indexOf(localeCache)]))
    : readPageContentLocale(database, route.pageId, locale, host, cache);
  const [fields, theme, template, injections, consent, seo, pageLocaleContent, translation] = await Promise.all([
    readFields(database, fieldOwners(host.siteId, route), cache, loadedEntryFields(route), moduleCatalog),
    routingLayout?.theme ?? readPageResource(layoutCache, () => readTheme(database, host.siteId, themeId)),
    readPageResource(templateCache, () => readTemplate(database, themeId, route.templateKey)),
    omitInjections
      ? Promise.resolve([] as JsonValue[])
      : readPageResource(injectionsCache, () => readInjections(database, cache)).then((rows) =>
          rows.filter((row) => row.domainId === null || row.domainId === host.domainId).map(({ domainId: _domainId, ...row }) => row),
        ),
    consentRecord,
    seoRecord,
    localeContent,
    openPublicTranslation(translationSource, host, locale),
  ]);
  signal?.throwIfAborted();
  if (!template) return errorPayload(database, cache, 404, "no-template", cacheMode, host, locale, localePrefixed, preview, { ...errorContext, translation });
  const layoutKey = layoutDetailBase(host.siteId, themeId);
  const templateKey = templateDetailBase(host.siteId, themeId, template.id);
  const pageKey = pageDetailBase(host.siteId, route.moduleId, route.entryId);
  const localizedPage = pageLocaleContent === undefined ? undefined : localizedPageContent(route.pageContent, pageLocaleContent);
  const documentKeys = [
    ...(theme ? [layoutKey] : []),
    templateKey,
    ...(seo.pagination ? [paginationSeoKey] : []),
    ...(pageLocaleContent === undefined && route.pageContent && Object.keys(route.pageContent).length > 0 ? [pageKey] : []),
  ];
  const consentValue = consent ?? null;
  const types = cmsTypes();
  const sourceLayout = theme?.content ?? {};
  const sourceTemplate = template.content;
  const sourcePage = localizedPage ?? route.pageContent;
  const memo = readQueryMemo();
  const deferAssetCache = referenceCache && !referenceCache.putMany && cacheMode === "public" &&
    memo?.deferPageAssetRefill && !memo.documentCandidate ? readWorkersRequestWaitUntil() : undefined;
  const stagedAssets = deferAssetCache ? new Map<string, unknown>() : undefined;
  const initialResources = deferAssetCache && coldCatalogs && prefetchedModules === null ? await cachedPageResources : undefined;
  const layoutCacheMiss = routingLayout?.publishedCacheMiss ?? (initialResources?.[cacheKeys.indexOf(layoutCache)] === null);
  const readAssetsFromDatabase = initialResources !== undefined && layoutCacheMiss && initialResources[cacheKeys.indexOf(templateCache)] === null &&
    (!referenceHintKey || initialResources.at(-1) === null);
  const referenceEntryReads: ReferenceEntryReads | undefined = readAssetsFromDatabase ? { entries: new Map(), routePaths: new Map() } : undefined;
  const entryGeneration = documentGeneration ?? undefined;
  const assetBundleGeneration = database.batchConcurrentReads && !memo?.documentCandidate ? documentGeneration : undefined;
  const [refs, modules, translated, fieldsComplete, childList, ancestors] = await Promise.all([
    resolvePublicRefs({
      database,
      cache: referenceCache,
      translation,
      host,
      locale,
      catalog: types,
      followEntryPages: false,
      entryGeneration,
      assetBundleGeneration,
      moduleCatalog,
      stagedAssets,
      readAssetsFromDatabase,
      referenceEntryReads,
      ...(publicStorageBase ? { publicStorageBase } : {}),
      initial: [
        ...collectRefs([sourceLayout, sourceTemplate, sourcePage, consentValue], types.matches),
        ...fields.flatMap((field) => collectKnownFieldRefs(field.source, field.fieldType, types.embeds, types.matches)),
      ],
    }),
    readOpenModules(moduleCatalog),
    translatePageDocuments(database, translation, host, locale, documentKeys),
    overlayLocalizedFields(database, translation, host, locale, fields),
    readChildList(database, cache, moduleCatalog, route.moduleKey, route.entryId),
    readPageAncestors(database, cache, translation, locale, host.defaultLocale, moduleCatalog, route.entryId, route.parentRecord, route.parentPage?.status === "active" ? route.parentPage.routePath : ""),
  ]);
  signal?.throwIfAborted();
  const copy = translated.value(paginationSeoKey);
  const localizedCopy = copy && typeof copy === "object" && "title" in copy && typeof copy.title === "string" &&
    "description" in copy && typeof copy.description === "string"
    ? { title: copy.title, description: copy.description } : seo.pagination;
  const themeDocument = (key: string, source: JsonValue | null) => translatedDocument(translated.value(key), source);
  const layout = themeDocument(layoutKey, sourceLayout);
  const templateContent = themeDocument(templateKey, sourceTemplate);
  const pageContent = localizedPage ?? themeDocument(pageKey, route.pageContent);
  const translatedRefs = [
    ...collectRefs([
      layout === sourceLayout ? undefined : layout,
      templateContent === sourceTemplate ? undefined : templateContent,
      pageContent === sourcePage ? undefined : pageContent,
    ], types.matches),
    ...fields.flatMap((field) => field.value === field.source
      ? []
      : collectKnownFieldRefs(field.value, field.fieldType, types.embeds, types.matches)),
  ];
  const followedComplete = translatedRefs.length === 0 || (await resolvePublicRefs({
    database,
    cache: referenceCache,
    translation,
    host,
    locale,
    catalog: types,
    followEntryPages: false,
    entryGeneration,
    assetBundleGeneration,
    ...(publicStorageBase ? { publicStorageBase } : {}),
    moduleCatalog,
    stagedAssets,
    readAssetsFromDatabase,
    referenceEntryReads,
    visited: refs.visited,
    into: refs.refs,
    initial: translatedRefs,
  })).complete;
  signal?.throwIfAborted();
  if (deferAssetCache && stagedAssets?.size) {
    deferAssetCache(writeRefCache(referenceCache, [...stagedAssets]).catch(error => {
      log.warn({ module: "cms", feature: "asset-reference-cache", message: "Unable to refill public asset cache", error });
    }));
  }
  if (references) void references.store().catch(() => undefined);
  const presented = presentFields(fields);
  return {
    kind: "page" as const,
    status: 200 as const,
    templateKey: route.templateKey,
    themeId,
    moduleId: route.moduleId,
    moduleKey: route.moduleKey,
    moduleName: route.moduleName,
    moduleRoutePrefix: route.moduleRoutePrefix,
    childList,
    ancestors: ancestors.items,
    modules,
    entryId: route.entryId,
    ...(route.entryCreatedAt ? { entryCreatedAt: route.entryCreatedAt } : {}),
    pageId: route.pageId,
    path,
    layout,
    template: templateContent,
    page: pageContent,
    fields: presented,
    refs: refs.refs,
    consent: consentValue,
    consentVisit: consentVisit(place, consentVersionValue(consentValue)),
    analytics: { enabled: true, consent: storedAnalyticsConsent(consentValue) },
    injections,
    seo: localizedCopy && seo.template && typeof seo.template === "object" && !Array.isArray(seo.template)
      ? { ...seo.template, pagination: seo.urlFormat === "path" ? { ...localizedCopy, urlFormat: "path" } : localizedCopy }
      : seo.template ?? null,
    seoFields: seo.fields,
    seoNoindex: seo.noindex,
    seoNoindexLocales: seo.noindexLocales,
    parent: route.parentModuleId
      ? {
          entryId: route.parentEntryId,
          moduleId: route.parentModuleId,
          moduleKey: route.parentModuleKey,
          moduleName: route.parentModuleName,
          moduleRoutePrefix: route.parentModuleRoutePrefix,
          ...(route.parentPage ?? {}),
        }
      : null,
    siteId: host.siteId,
    locale,
    defaultLocale: host.defaultLocale,
    defaultCurrency: host.defaultCurrency,
    supportedLocales: host.supportedLocales,
    localeRouting: host.localeRouting,
    localeHosts: host.localeHosts,
    domainLocale: host.domainLocale?.trim().toLowerCase() || null,
    ...(localePrefixed ? { localePrefixed: true } : {}),
    cache: cacheMode,
    translationComplete: translated.complete && fieldsComplete && refs.complete && followedComplete && ancestors.complete,
    ...(preview ? { preview: true as const, ...(previewTicket ? { previewTicket } : {}) } : {}),
  };
}

async function readManifest(
  database: Database,
  cache: Cache | undefined,
  translationSource: PublicPageTranslation | undefined,
  host: HostRow,
  locale: string,
  path: string,
  cacheMode: PublicPageCache,
  localePrefixed = false,
  acceptedPreview = false,
  errorContext?: ErrorTemplateContext,
): Promise<PublicPagePayload> {
  const template = await readCached(
    cache,
    manifestCacheKey(),
    () => readManifestTemplate(database, host.siteId, host.domainId),
  );
  if (!template) return errorPayload(database, cache, 404, "no-manifest", cacheMode, host, locale, localePrefixed, acceptedPreview, errorContext);
  const fields = await readFields(database, [{
    ownerId: host.siteId,
    scope: "site",
  }], cache);
  const translation = await openPublicTranslation(translationSource, host, locale);
  const fieldsComplete = await overlayLocalizedFields(database, translation, host, locale, fields);
  const presented = presentFields(fields).site ?? {};
  const types = cmsTypes();
  const resolved = await resolvePublicRefs({
    database,
    cache,
    translation,
    host,
    locale,
    catalog: types,
    ...(errorContext?.publicStorageBase ? { publicStorageBase: errorContext.publicStorageBase } : {}),
    initial: fields.flatMap((field) => collectKnownFieldRefs(field.value, field.fieldType, types.embeds, types.matches)),
  });
  return {
    kind: "manifest",
    status: 200,
    path,
    contentType: path === "/browserconfig.xml" ? "application/xml; charset=utf-8" : "application/manifest+json; charset=utf-8",
    document: template,
    fields: presented,
    refs: resolved.refs,
    siteId: host.siteId,
    locale,
    cache: cacheMode,
    translationComplete: fieldsComplete && resolved.complete,
  };
}

type PublishedPublicDocument = { kind: "robots"; body: string } | { kind: "sitemap"; document: SitemapDocument; body: string };

async function readStoredPublicDocument(database: Database, cache: Cache | undefined, storage: () => Promise<PublicFileStorage>, origin: string, path: string, siteId: string, locale: string, version: string, prefetched?: string | null): Promise<{ version: string; payload?: PublicPagePayload }> {
  const key = publicFileCacheKey(origin, version, path);
  const value = prefetched === undefined ? await cache?.get(key).catch(() => null) : prefetched;
  const cached = parseJson(value ?? null) as PublishedPublicDocument | undefined;
  const file = cached ?? await readPublishedFile<PublishedPublicDocument>(await storage(), origin, version, path);
  if (!file || file.kind !== (path === "/robots.txt" ? "robots" : "sitemap")) return { version };
  if (!cached && cache) {
    const value = JSON.stringify(file);
    if (new TextEncoder().encode(value).byteLength <= 1024 * 1024) await cache.put(key, value, { expirationTtl: 86_400 }).catch(() => undefined);
  }
  if (!cached) {
    const current = await publicFilesVersion(database);
    if (current !== version) return { version: current };
  }
  return { version, payload: { ...file, status: 200, siteId, locale, cache: "no-store", translationComplete: true } };
}

const pageSnapshotWarmBatchSize = 12;
const pageSnapshotWarmPriorityLimit = 4;

type PageWarmTarget = { url: string; locale: string };

type PageSnapshotWarmCursor = Readonly<{
  generations: readonly (string | null)[];
  offset: number;
  remaining: number;
  targetCount: number;
  retryAfter?: number;
  pendingHomeDocuments?: readonly string[];
  pendingDocuments?: readonly string[];
}>;

export async function warmPublishedPageSnapshots(database: Database, cache: Cache, translation: Translation, publicStorageBase?: string,
  warmDocument?: (target: PageWarmTarget) => Promise<void>, staticDocumentUrls: readonly string[] = []) {
  const { site, domains: { value: { items } } } = await readSiteAndDomains(cmsConfigFrom(database));
  const domains = items.filter(domain => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  if (!domains.length) return;
  if (site?.value.status !== "active" || !site.value.publishedThemeId) return;
  const generations = await cache.getMany([documentGenerationKey, localeRoutingCacheGenerationKey,
    ...site.value.supportedLocales.map(translationLocaleGenerationKey), htmlDocumentGenerationKey, entryDocumentGenerationKey]);
  const stateKey = "public-page-snapshot-warm:v2";
  const state = await readStoredJson<PageSnapshotWarmCursor>(cache, stateKey);
  const saved = state?.found ? state.value : undefined;
  const sameGeneration = saved?.generations.length === generations.length &&
    generations.every((generation, index) => generation === saved.generations[index]);
  const resting = sameGeneration && saved.retryAfter && saved.retryAfter > Date.now();
  const retryDocuments = new Set(sameGeneration && warmDocument ? saved.pendingDocuments ?? saved.pendingHomeDocuments : undefined);
  if (resting && !retryDocuments.size) return;
  const staticUrls = new Set(staticDocumentUrls);
  const publishesHtml = (target: PageWarmTarget) => isWarmHomepage(target) || staticUrls.has(target.url);
  const readTargets = async () => {
    const targets = await pageWarmTargets(database, site.value, domains);
    const byPriority = targets.map(target => ({
      target,
      home: isWarmHomepage(target),
    }));
    byPriority.sort((left, right) => Number(right.home) - Number(left.home) || left.target.url.localeCompare(right.target.url));
    return byPriority.map(({ target }) => target);
  };
  const targetsKey = "public-page-snapshot-targets:v3:" + [generations[0], generations[1], generations.at(-1)].join(":");
  const targets = await readExpiring(cache, targetsKey, readTargets, 3600);
  const pendingDocuments = new Set<string>();
  const documentFailures: unknown[] = [];
  const submitDocument = warmDocument && (async (target: PageWarmTarget) => {
    try {
      await warmDocument(target);
      pendingDocuments.delete(target.url);
    } catch (error) {
      pendingDocuments.add(target.url);
      documentFailures.push(error);
    }
  });
  if (submitDocument && retryDocuments.size) {
    for (const target of targets) {
      if (retryDocuments.has(target.url) && publishesHtml(target)) await submitDocument(target);
    }
  }
  if (resting) {
    await cache.put(stateKey, JSON.stringify({ ...saved, pendingDocuments: [...pendingDocuments] }));
    if (documentFailures.length) throw new AggregateError(documentFailures, "Published page HTML warm-up submission failed");
    return;
  }
  const offset = (saved?.offset ?? 0) % (targets.length || 1);
  const remaining = sameGeneration && saved.targetCount === targets.length && saved.remaining > 0 ? saved.remaining : targets.length;
  const priority: PageWarmTarget[] = [];
  if (!sameGeneration && (offset !== 0 || staticUrls.size)) {
    const changedLocales = new Set(site.value.supportedLocales.flatMap((locale, index) =>
      generations[index + 2] === saved?.generations[index + 2] ? [] : [locale.toLowerCase()]));
    const siteChanged = generations[0] !== saved?.generations[0] || generations[1] !== saved?.generations[1] ||
      generations.at(-1) !== saved?.generations.at(-1) || generations.at(-2) !== saved?.generations.at(-2);
    for (const target of targets) {
      if (publishesHtml(target) && (siteChanged || changedLocales.has(target.locale))) priority.push(target);
      if (priority.length === pageSnapshotWarmPriorityLimit || (!staticUrls.size && !isWarmHomepage(target))) break;
    }
  }
  const count = Math.min(remaining, pageSnapshotWarmBatchSize - priority.length);
  const rotation = targets.slice(offset, offset + count);
  rotation.push(...targets.slice(0, count - rotation.length));
  try {
    await warmPageSnapshotTargets(database, cache, translation, [...priority, ...rotation.filter(target => !priority.includes(target))], publicStorageBase,
      submitDocument && (async target => {
        if (publishesHtml(target) && !retryDocuments.has(target.url)) await submitDocument(target);
      }));
  } finally {
    const cursor: PageSnapshotWarmCursor = {
      generations,
      offset: (offset + count) % (targets.length || 1),
      remaining: remaining - count,
      targetCount: targets.length,
      ...(remaining === count ? { retryAfter: Date.now() + 300_000 } : {}),
      ...(pendingDocuments.size ? { pendingDocuments: [...pendingDocuments] } : {}),
    };
    await cache.put(stateKey, JSON.stringify(cursor));
  }
  if (documentFailures.length) throw new AggregateError(documentFailures, "Published page HTML warm-up submission failed");
}

export async function warmPageSnapshotTargets<T extends { url: string }>(database: Database, cache: Cache, translation: PublicPageTranslation, targets: readonly T[],
  publicStorageBase?: string, onReady?: (target: T) => Promise<void>, archiveHomepages = false) {
  const pages = createPublicPageService(database, cache, translation, {
    mode: "production", snapshots: true, publicStorageBase,
    ...(archiveHomepages ? { homepageSnapshots: "publish" as const } : {}),
  });
  const failures: unknown[] = [];
  for (const target of targets) {
    const url = new URL(target.url);
    try {
      const page = await withQueryMemo(createQueryMemo(), () => pages.get({ host: url.hostname, path: url.pathname, origin: url.origin }));
      if (page.status >= 500) throw new Error(`Snapshot source returned ${page.status}`);
      if (archiveHomepages && page.kind === "page" && page.cache === "public" && !page.translationComplete) {
        throw new Error("The homepage Payload is waiting for translations");
      }
      if (onReady && page.kind === "page" && page.cache === "public" && page.translationComplete) await onReady(target);
    } catch (error) {
      failures.push(error);
      log.warn({ module: "cms", feature: "page-snapshot-warm", message: `Unable to warm ${url.hostname}${url.pathname}`, error });
    }
  }
  if (failures.length) throw new AggregateError(failures, "Page snapshot warm-up failed");
}

export function isWarmHomepage(target: PageWarmTarget) {
  return resolveWarmPath(new URL(target.url).pathname, target.locale) === "/";
}

function resolveWarmPath(path: string, locale: string) {
  const prefix = "/" + locale.toLowerCase();
  return path === prefix ? "/" : path.startsWith(prefix + "/") ? path.slice(prefix.length) : path;
}

export async function rebuildPublicDocuments(database: Database, storage: PublicFileStorage, origins: readonly string[] = [], cache?: Cache) {
  const version = await publicFilesVersion(database);
  const { value: { items } } = await readDomainsRecord(cmsConfigFrom(database));
  let grouped: Awaited<ReturnType<typeof sitemapPages>> | undefined;
  for (const domain of items) {
    if (!canonicalPolicyPublishesValue(domain.canonicalPolicy)) continue;
    const host = await readHost(database, undefined, domain.host);
    if (!host?.themeId || host.siteStatus !== "active") continue;
    const matching = origins.filter(origin => new URL(origin).hostname === host.host);
    for (const origin of new Set([`https://${host.host}`, ...matching])) {
      if (await publicFilesReady(storage, origin, version, cache)) {
        if (!cache) await prunePublishedFiles(storage, origin, version).catch(() => undefined);
        continue;
      }
      grouped ??= await sitemapPages(database, host.siteId);
      const files = new Map<string, PublishedPublicDocument>();
      const index: string[] = [];
      for (const [key, rows] of grouped) {
        chunkSitemap(sitemapUrls(origin, host, rows)).forEach((urls, part) => {
          const path = sitemapPartPath(key, part);
          const document: SitemapDocument = { type: "urlset", urls };
          files.set(path, { kind: "sitemap", document, body: sitemapXml(document) });
          index.push(origin + path);
        });
      }
      const document: SitemapDocument = { type: "index", urls: index };
      files.set("/sitemap.xml", { kind: "sitemap", document, body: sitemapXml(document) });
      files.set("/robots.txt", { kind: "robots", body: await readRobotsBody(database, origin) });
      if (version !== await publicFilesVersion(database)) return;
      await publishPublicFiles(storage, origin, version, files, cache);
      await prunePublishedFiles(storage, origin, version).catch(() => undefined);
    }
  }
}

async function readSitemapIndex(database: Database, cache: Cache | undefined, host: HostRow, origin: string, locale: string, cacheMode: PublicPageCache, version?: string): Promise<PublicPagePayload> {
  const grouped = await readSitemapScan(database, cache, host.siteId, version);
  const urls: string[] = [];
  for (const [key, rows] of grouped) {
    const parts = chunkSitemap(sitemapUrls(origin, host, rows));
    parts.forEach((_part, index) => {
      urls.push(origin + sitemapPartPath(key, index));
    });
  }
  return { kind: "sitemap", status: 200, document: { type: "index", urls }, siteId: host.siteId, locale, cache: cacheMode, translationComplete: true };
}

async function readSitemapModule(
  database: Database,
  cache: Cache | undefined,
  host: HostRow,
  origin: string,
  locale: string,
  name: string,
  cacheMode: PublicPageCache,
  acceptedPreview = false,
  errorContext?: ErrorTemplateContext,
  version?: string,
): Promise<PublicPagePayload> {
  const requested = sitemapPart(await readSitemapScan(database, cache, host.siteId, version), name);
  if (!requested) return errorPayload(database, cache, 404, "sitemap-module", cacheMode, host, locale, false, acceptedPreview, errorContext);
  const parts = chunkSitemap(sitemapUrls(origin, host, requested.rows));
  const urls = parts[requested.part - 1];
  if (!urls) return errorPayload(database, cache, 404, "sitemap-module", cacheMode, host, locale, false, acceptedPreview, errorContext);
  return {
    kind: "sitemap",
    status: 200,
    document: { type: "urlset", urls },
    siteId: host.siteId,
    locale,
    cache: cacheMode,
    translationComplete: true,
  };
}

async function sitemapPages(database: Database, siteId: string, pageId?: string, warm = false, homepageOnly = false,
  routePaths?: readonly string[], moduleId?: string) {
  const pageKinds = cmsModuleKindsWithPages();
  if (!pageKinds.length) return groupSitemapRows([]);
  const db = orm(database);
  const rows = await db
    .table("cms_modules")
    .as("module")
    .selectRaw(
      "module.id as module_id, module.key as module_key, page.route_path as route_path, page.updated_at, page.id as page_id, seo_locale.locale as noindex_locale",
    )
    .joinRaw("left join cms_seo_modules seo_module on seo_module.module_id=module.id")
    .joinRaw(
      `left join cms_pages page on page.module_id=module.id and page.status='active'${warm ? "" : `
        and not exists (select 1 from cms_seo_pages seo_page where seo_page.page_id=page.id
          and (coalesce(seo_page.include_in_sitemap, 1)<>1 or coalesce(seo_page.noindex, 0)<>0))`}`,
    )
    .joinRaw(
      `left join cms_seo_locales seo_locale on seo_locale.page_id=page.id and seo_locale.noindex=1${warm ? " and 1=0" : ""}`,
    )
    .whereRaw(
      `module.status='active' and module.type in (${pageKinds.map(() => "?").join(", ")})
          ${warm ? "" : "and coalesce(seo_module.include_in_sitemap, 1)=1"}
          ${pageId ? "and page.id=?" : ""}
          ${moduleId ? "and module.id=?" : ""}
          ${homepageOnly ? "and page.route_path='/'" : ""}
          ${routePaths?.length ? `and page.route_path in (${routePaths.map(() => "?").join(", ")})` : ""}`,
    )
    .orderByRaw("module.sort_order, module.key, route_path")
    .statement(...pageKinds, ...(pageId ? [pageId] : []), ...(moduleId ? [moduleId] : []), ...(routePaths ?? []))
    .all<SitemapRow>();
  return groupSitemapRows(await filterSitemapEntries(database, rows.results));
}

export function sitemapScanCacheKey(siteId: string) {
  return `sitemap-scan:${siteId}`;
}

export function merchantFeedCacheKey(siteId: string, locale: string, moduleKey: string, origin: string) {
  return `merchant-feed:${siteId}:${locale}:${moduleKey}:${origin}`;
}

async function readSitemapScan(database: Database, cache: Cache | undefined, siteId: string, version?: string) {
  const key = sitemapScanCacheKey(siteId) + (version ? ":" + version : "");
  const stored = await readExpiring(cache, key, () => sitemapPages(database, siteId).then((grouped) => Object.fromEntries(grouped)));
  return new Map(Object.entries(stored));
}

function sitemapPart(grouped: ReadonlyMap<string, readonly { route_path: string; updated_at: string; noindexLocales: string[] }[]>, name: string) {
  const split = /^(.*)-([2-9]|\d{2,})$/.exec(name);
  if (grouped.has(name)) return { part: 1, rows: grouped.get(name) ?? [] };
  if (!split?.[1] || !split[2] || !grouped.has(split[1])) return undefined;
  return { part: Number(split[2]), rows: grouped.get(split[1]) ?? [] };
}

export async function listIndexablePublicUrls(database: Database, host: string) {
  const hostRow = await readHost(database, undefined, normalizeDomainHost(host.trim()));
  if (!hostRow || !canonicalPolicyPublishesValue(hostRow.canonicalPolicy)) return [];
  const origin = `https://${hostRow.host}`;
  const urls = new Set<string>();
  for (const rows of (await sitemapPages(database, hostRow.siteId)).values()) {
    for (const url of sitemapUrls(origin, hostRow, rows)) urls.add(url.loc);
  }
  return [...urls];
}

export async function auditSitemapParts(database: Database, host: string, pageId?: string) {
  const domain = await readHost(database, undefined, host);
  if (!domain || !canonicalPolicyPublishesValue(domain.canonicalPolicy) || domain.siteStatus !== "active") return [];
  const origin = "https://" + host;
  const parts = [];
  for (const [key, rows] of await sitemapPages(database, domain.siteId, pageId)) {
    for (const [i, pages] of chunkSitemap(sitemapUrls(origin, domain, rows)).entries()) {
      parts.push({ url: origin + "/sitemap-" + key + (i ? "-" + (i + 1) : "") + ".xml", pages });
    }
  }
  return parts;
}

type PageWarmOptions = {
  pageId?: string; moduleId?: string; locale?: string; homepageOnly?: boolean; addresses?: ReadonlySet<string>; excludeOverrides?: boolean;
};

export async function publicPageWarmTargets(database: Database, hostnames: string | readonly string[] | undefined, options: PageWarmOptions) {
  const hosts = typeof hostnames === "string" ? [hostnames] : hostnames;
  if (hosts?.length === 0) return [];
  const { site, domains } = await readSiteAndDomains(cmsConfigFrom(database));
  if (site?.value.status !== "active" || !site.value.publishedThemeId) return [];
  const selected = hosts
    ? hosts.flatMap(host => domains.value.items.filter(domain => domain.host === host))
    : domains.value.items;
  const targets = await pageWarmTargets(database, site.value, selected.filter(domain => canonicalPolicyPublishesValue(domain.canonicalPolicy)),
    options);
  const locale = options.locale?.toLowerCase();
  return locale ? targets.filter(target => target.locale === locale) : targets;
}

async function pageWarmTargets(database: Database, site: SiteDocument, domains: readonly DomainDocument[], options: PageWarmOptions = {}) {
  const { pageId, moduleId, homepageOnly, addresses, excludeOverrides } = options;
  if (!domains.length || !site.publishedThemeId || !await readTheme(database, cmsSiteOwnerId, site.publishedThemeId)) return [];
  const supportedLocales = site.supportedLocales.map(locale => locale.toLowerCase());
  const pages: { route_path: string }[] = [];
  if (addresses) {
    const paths = [...new Set([...addresses].map(address => pageContentPath(new URL(address).pathname, supportedLocales, site.localeRouting)))];
    for (let offset = 0; offset < paths.length; offset += 80) {
      const rows = await sitemapPages(database, cmsSiteOwnerId, pageId, true, homepageOnly, paths.slice(offset, offset + 80), moduleId);
      pages.push(...[...rows.values()].flat());
    }
  } else {
    const rows = await sitemapPages(database, cmsSiteOwnerId, pageId, true, homepageOnly, undefined, moduleId);
    pages.push(...[...rows.values()].flat());
  }
  const targets = domains.flatMap(domain => {
    const unprefixed = unprefixedLocale({ domainLocale: domain.defaultLocale, defaultLocale: site.defaultLocale, supportedLocales });
    const locales = site.localeRouting === "host" ? [unprefixed] : supportedLocales;
    return pages.flatMap(page => locales.flatMap(locale => {
      const url = new URL(`https://${domain.host}${publicLocalePath(page.route_path, locale, unprefixed)}`).href;
      return !addresses || addresses.has(url) ? [{ url, locale, domainId: domain.id }] : [];
    }));
  });
  if (!excludeOverrides || !targets.length) return targets.map(({ url, locale }) => ({ url, locale }));
  const candidates = targets.map(target => ({ ...target, address: new URL(target.url) }))
    .filter(target => !isPublicDocumentPath(target.address.pathname));
  const isOverride = await publicPathOverrides(database, addresses ? candidates.map(target => target.address.pathname) : undefined);
  return candidates.flatMap(({ url, locale, domainId, address }) => isOverride(address, domainId) ? [] : [{ url, locale }]);
}

export function pageTargetDocumentKeys(targets: readonly { url: string }[], generationKey = pageDocumentPathGenerationKey) {
  return [...new Set(targets.flatMap(({ url }) => {
    const address = new URL(url);
    const key = generationKey(address.hostname, address.pathname);
    return key ? [key] : [];
  }))];
}

export async function advancePagePathGenerations(cache: Cache, keys: readonly string[]) {
  const generation = `${Date.now()}:${crypto.randomUUID()}`;
  await Promise.all(keys.map(key => cache.put(key, generation)));
  return generation;
}

function sitemapUrls(origin: string, host: HostRow, rows: readonly Readonly<{ route_path: string; updated_at: string; noindexLocales: readonly string[] }>[]) {
  const unprefixed = unprefixedLocale(host);
  if (host.localeRouting === "host") return hostSitemapUrls(origin, host, unprefixed, rows);
  const urls: SitemapUrl[] = [];
  for (const row of rows) {
    const blocked = new Set(row.noindexLocales.map((item) => item.toLowerCase()));
    const visible = host.supportedLocales.filter((item) => !blocked.has(item.toLowerCase()));
    if (!visible.length) continue;
    const alternates = localeAlternates({ origin, path: row.route_path, siteDefault: host.defaultLocale, unprefixed, locales: visible, blocked: [...blocked] });
    for (const item of visible) {
      urls.push({
        loc: `${origin}${publicLocalePath(row.route_path, item, unprefixed)}`,
        lastmod: row.updated_at,
        alternates,
      });
    }
  }
  return urls;
}

function hostSitemapUrls(origin: string, host: HostRow, unprefixed: string, rows: readonly Readonly<{ route_path: string; updated_at: string; noindexLocales: readonly string[] }>[]) {
  const protocol = new URL(origin).protocol === "http:" ? "http:" : "https:";
  const urls: SitemapUrl[] = [];
  const bare = unprefixed.toLowerCase();
  for (const row of rows) {
    const blocked = new Set(row.noindexLocales.map((item) => item.toLowerCase()));
    if (blocked.has(bare)) continue;
    const visible = host.supportedLocales.filter((item) => !blocked.has(item.toLowerCase()));
    urls.push({
      loc: `${origin}${publicLocalePath(row.route_path, bare, bare)}`,
      lastmod: row.updated_at,
      alternates: hostLocaleAlternates({
        protocol,
        path: row.route_path,
        siteDefault: host.defaultLocale,
        locales: visible,
        hosts: host.localeHosts,
        blocked: [...blocked],
      }),
    });
  }
  return urls;
}

type SitemapRow = Readonly<{
  module_id: string;
  module_key: string;
  route_path: string | null;
  updated_at: string | null;
  page_id: string | null;
  noindex_locale: string | null;
}>;

async function filterSitemapEntries(database: Database, rows: readonly SitemapRow[]) {
  const active = await activeEntryPageIds(database, rows.flatMap((row) => row.page_id ? [{ moduleId: row.module_id, pageId: row.page_id }] : []));
  return rows.map((row) => row.page_id && !active.has(row.page_id) ? { ...row, page_id: null } : row);
}

function groupSitemapRows(rows: readonly SitemapRow[]) {
  const grouped = new Map<string, { route_path: string; updated_at: string; noindexLocales: string[] }[]>();
  const pages = new Map<string, { route_path: string; updated_at: string; noindexLocales: string[] }>();
  for (const row of rows) {
    const list = grouped.get(row.module_key) ?? [];
    grouped.set(row.module_key, list);
    if (!row.route_path || !row.updated_at || !row.page_id) continue;
    const existing = pages.get(row.page_id);
    if (existing) {
      if (row.noindex_locale) existing.noindexLocales.push(row.noindex_locale);
      continue;
    }
    const page = { route_path: row.route_path, updated_at: row.updated_at, noindexLocales: row.noindex_locale ? [row.noindex_locale] : [] };
    pages.set(row.page_id, page);
    list.push(page);
  }
  return grouped;
}

const sitemapEncoder = new TextEncoder();
const utf8 = (value: string) => sitemapEncoder.encode(value).byteLength;
const sitemapWrapperBytes = utf8(
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n</urlset>\n`,
);

function chunkSitemap(urls: readonly SitemapUrl[]) {
  const chunks: SitemapUrl[][] = [];
  let current: SitemapUrl[] = [];
  let bytes = sitemapWrapperBytes;
  let alternates: SitemapUrl["alternates"] | undefined;
  let alternateBytes = 0;
  for (const url of urls) {
    if (url.alternates !== alternates) {
      alternates = url.alternates;
      const links = alternates.map((item) => `<xhtml:link rel="alternate" hreflang="${xmlAttr(item.hreflang)}" href="${xmlAttr(item.href)}"/>`).join("");
      alternateBytes = utf8(links);
    }
    const lastmod = url.lastmod ? `<lastmod>${xmlText(url.lastmod)}</lastmod>` : "";
    const size = utf8(`<url><loc>${xmlText(url.loc)}</loc>${lastmod}</url>\n`) + alternateBytes;
    if (current.length > 0 && (current.length >= sitemapUrlLimit || bytes + size > sitemapByteLimit)) {
      chunks.push(current);
      current = [];
      bytes = sitemapWrapperBytes;
    }
    current.push(url);
    bytes += size;
  }
  chunks.push(current);
  return chunks;
}

function xmlText(value: string) {
  return value.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

function xmlAttr(value: string) {
  return xmlText(value).replace(/["']/g, (char) => (char === `"` ? "&quot;" : "&apos;"));
}

function unprefixedLocale(host: Pick<HostRow, "supportedLocales" | "domainLocale" | "defaultLocale">) {
  const supported = host.supportedLocales.map((item) => item.toLowerCase());
  const domain = host.domainLocale?.trim().toLowerCase() ?? "";
  if (domain && supported.includes(domain)) return domain;
  return host.defaultLocale.toLowerCase();
}

function localeHostsFor(
  domains: readonly Readonly<{ host: string; canonicalPolicy: string; defaultLocale: string | null }>[],
  sourceLocale: string,
  supportedLocales: readonly string[],
) {
  const supported = new Set(supportedLocales.map((item) => item.toLowerCase()));
  const source = sourceLocale.trim().toLowerCase();
  return domains.flatMap((domain) => {
    if (!canonicalPolicyPublishesValue(domain.canonicalPolicy)) return [];
    const domainLocale = domain.defaultLocale?.trim().toLowerCase() ?? "";
    const locale = domainLocale && supported.has(domainLocale) ? domainLocale : source;
    return [{ locale, host: domain.host }];
  });
}

function fieldOwners(siteId: string, route: RouteRow): FieldOwner[] {
  const owners: FieldOwner[] = [
    { ownerId: siteId, scope: "site" },
    { moduleId: route.moduleId, ownerId: route.moduleId, scope: "module" },
    { moduleId: route.moduleId, ownerId: route.entryId, scope: "entry" },
  ];
  if (route.parentModuleId) {
    owners.push({ moduleId: route.parentModuleId, ownerId: route.parentModuleId, scope: "parentModule" });
  }
  if (route.parentEntryId && route.parentModuleId) {
    owners.push({ moduleId: route.parentModuleId, ownerId: route.parentEntryId, scope: "parentEntry" });
  }
  return owners;
}

type RouteRow = Readonly<{
  pageId: string;
  pageStatus: string;
  templateKey: string;
  pageContent: JsonValue;
  moduleId: string;
  moduleKey: string;
  moduleName: string;
  moduleRoutePrefix: string;
  moduleStatus: string;
  entryId: string;
  entryCreatedAt?: string;
  entryStatus: string;
  parentEntryId: string | null;
  parentRecord: CachedEntry | null;
  parentModuleId: string | null;
  parentModuleKey: string;
  parentModuleName: string;
  parentModuleRoutePrefix: string;
  entryFields: Readonly<Record<string, unknown>> | undefined;
  entrySourceReady: boolean;
  parentEntryFields: Readonly<Record<string, unknown>> | undefined;
  parentEntrySourceReady: boolean;
  parentPage: Readonly<{
    routePath: string;
    routeKey: string;
    routePrefix: string;
    templateKey: string;
    status: string;
  }> | null;
}>;

export type PublicPageIdentity = Readonly<{
  moduleId: string;
  entryId: string;
  pageId: string;
}>;

/** Route identity for a visitor path. Stops at the page, entry, and module ids. */
export async function readPublicPageIdentity(database: Database, path: string): Promise<PublicPageIdentity | undefined> {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (!site || site.value.status !== "active") return undefined;
  let rooted: string;
  try {
    rooted = normalizePath(path);
  } catch {
    return undefined;
  }
  if (isPublicDocumentPath(rooted)) return undefined;
  const supported = site.value.supportedLocales.map((item) => item.toLowerCase());
  const content = pageContentPath(rooted, supported, site.value.localeRouting);
  if (!content) return undefined;
  const route = await findRoute(database, undefined, content);
  if (!route) return undefined;
  if (route.pageStatus !== "active" || route.entryStatus !== "active" || route.moduleStatus !== "active") return undefined;
  if (route.templateKey === errorTemplateKey) return undefined;
  return { moduleId: route.moduleId, entryId: route.entryId, pageId: route.pageId };
}

export async function readLandingPathConfiguration(database: Database, siteId: string, host: string, path: string) {
  const rooted = normalizePath(path);
  const domain = await readHost(database, undefined, host);
  if (domain?.siteId !== siteId || domain.siteStatus !== "active") return { status: "host_not_in_active_site" as const };
  if (canonicalPolicyRedirectsValue(domain.canonicalPolicy) && domain.redirectTo) {
    return { status: "redirect" as const, redirect: {
      kind: "domain", statusCode: domain.redirectStatus === 301 ? 301 : 302,
      location: expandDomainTemplate(domain.redirectTo, rooted),
    } };
  }
  const locale = resolveLocale(rooted, domain);
  const canonical = unprefixedLocale(domain);
  if (locale.prefixed && locale.locale === canonical) {
    const location = publicLocalePath(locale.path, locale.locale, canonical);
    if (location !== rooted) return { status: "redirect" as const, redirect: { kind: "locale", statusCode: 301, location } };
  }
  const file = await orm(database).table("cms_files").selectRaw("1 as present")
    .whereRaw("path = ? and (domain_id is null or domain_id = ?)", rooted, domain.domainId).first();
  if (file) return { status: "site_file" as const };
  const redirect = await readRedirect(database, undefined, siteId, rooted, host);
  if (redirect && isSameSitePath(redirect.toPath) && !hasHeaderBreak(redirect.toPath)) {
    return { status: "redirect" as const, redirect: { kind: "path", statusCode: redirect.statusCode, location: redirect.toPath } };
  }
  const page = await readPublicPageIdentity(database, rooted);
  return page ? { status: "page" as const, page } : { status: "page_not_found" as const };
}

export async function findActiveStaticPageAddresses(database: Database, urls: readonly URL[]) {
  const active = new Set<string>();
  const { site, domains } = await readSiteAndDomains(cmsConfigFrom(database));
  if (site?.value.status !== "active") return active;
  const publishingDomains = new Map(domains.value.items.filter(domain => canonicalPolicyPublishesValue(domain.canonicalPolicy))
    .map(domain => [domain.host, domain]));
  const supportedLocales = site.value.supportedLocales.map(locale => locale.toLowerCase());
  const targets = urls.flatMap(url => {
    const domain = publishingDomains.get(url.hostname);
    if (!domain || isPublicDocumentPath(url.pathname)) return [];
    const host = { domainLocale: domain.defaultLocale, defaultLocale: site.value.defaultLocale, supportedLocales,
      localeRouting: site.value.localeRouting };
    const locale = resolveLocale(url.pathname, host);
    if (locale.prefixed && locale.locale === unprefixedLocale(host) &&
        publicLocalePath(locale.path, locale.locale, locale.locale) !== url.pathname) return [];
    return [{ url, domainId: domain.id, path: locale.path }];
  });
  if (!targets.length) return active;
  const isOverride = await publicPathOverrides(database);
  const candidates = targets.filter(({ url, domainId }) => !isOverride(url, domainId));
  const paths = [...new Set(candidates.map(target => target.path))];
  const pages: { route_path: string; module_id: string; id: string }[] = [];
  for (let offset = 0; offset < paths.length; offset += 80) {
    const batch = paths.slice(offset, offset + 80);
    const rows = await orm(database).table("cms_pages").as("page")
      .selectRaw("page.route_path,page.module_id,page.id")
      .joinRaw("join cms_modules module on module.id=page.module_id")
      .whereRaw(`page.status='active' and module.status='active' and page.template_key<>?
        and page.route_path in (${batch.map(() => "?").join(", ")})`, errorTemplateKey, ...batch)
      .getResult<(typeof pages)[number]>();
    pages.push(...rows.results);
  }
  const entries = await activeEntryPageIds(database, pages.map(page => ({ moduleId: page.module_id, pageId: page.id })));
  const activePaths = new Set(pages.filter(page => entries.has(page.id)).map(page => page.route_path));
  for (const { url, path } of candidates) {
    if (activePaths.has(path)) active.add(url.href);
  }
  return active;
}

async function publicPathOverrides(database: Database, paths?: readonly string[]) {
  const selected = paths && [...new Set(paths)];
  const load = async <Row>(catalog: (database: Database, paths?: readonly string[]) => Promise<Row[]>) => {
    if (!selected) return catalog(database);
    const rows: Row[] = [];
    for (let offset = 0; offset < selected.length; offset += 80) rows.push(...await catalog(database, selected.slice(offset, offset + 80)));
    return rows;
  };
  const [files, redirects] = await Promise.all([load(loadFilePathCatalog), load(loadRedirectCatalog)]);
  const filePaths = new Set(files.map(row => (row.domainId ?? "") + "\0" + row.path));
  const redirectPaths = new Set(redirects.filter(row => isSameSitePath(row.toPath) && !hasHeaderBreak(row.toPath))
    .map(row => (row.host ?? "") + "\0" + row.fromPath));
  return (url: URL, domainId: string) => {
    const path = "\0" + url.pathname;
    return filePaths.has(domainId + path) || filePaths.has(path) || redirectPaths.has(url.hostname + path) || redirectPaths.has(path);
  };
}

function pageContentPath(path: string, supported: readonly string[], routing: SiteLocaleRouting) {
  if (routing === "host") return path;
  const split = splitPublicLocale(path, supported);
  if (!split) return path;
  return split.path;
}

function isPublicDocumentPath(path: string) {
  return isPublishedFilePath(path)
    || path === "/.well-known/ard.json"
    || path === "/llms.txt"
    || path === "/manifest.webmanifest"
    || path === "/browserconfig.xml"
    || Boolean(merchantModuleKey(path));
}

async function readChildList(database: Database, cache: Cache | undefined, catalog: ModuleCatalogReader, key: string, parentId: string) {
  const children = (await catalog()).filter(module => module.status === "active" && module.parentKey === key &&
    (!cmsModuleKindShowsVisibility(module.type) || module.visibility === "public"));
  const external = children.filter(module => module.key !== key);
  const candidates = external.length ? external : children;
  if (candidates.length !== 1) return null;
  const child = candidates[0]!;
  const module = await readQueryModule(database, child.id, parentId);
  if (!module?.entity_active) return null;
  const ids = await readListIds(database, cache, { moduleId: child.id, parentId }, module);
  return { moduleId: child.id, moduleKey: child.key, ids };
}

async function readOpenModules(moduleCatalog: ModuleCatalogReader) {
  const modules = await moduleCatalog();
  const queryableKeys = new Set(modules
    .filter((module) => module.status === "active" && module.entityActive
      && (!cmsModuleKindShowsVisibility(module.type) || module.visibility === "public"))
    .map((module) => module.key));
  return modules.flatMap((module) => {
    if (module.status !== "active") return [];
    const definition = queryableKeys.has(module.key) ? JSON.parse(module.fixedSchemaJson) as {
      categoryLists?: { key: string; field: string }[];
      entryProperties?: { key: string; reference?: string; visibility?: string }[];
    } : undefined;
    const categoryLists = definition?.categoryLists?.filter((list) =>
      definition?.entryProperties?.some((field) => field.key === list.field && field.visibility !== "private"
        && field.reference && queryableKeys.has(field.reference)),
    );
    return [{
      id: module.id,
      key: module.key,
      name: module.name,
      routePrefix: module.routePrefix,
      parentKey: module.parentKey,
      listCreatedAt: module.listCreatedAt ?? "asc",
      ...(categoryLists?.length ? { categoryLists: categoryLists.map(({ key, field }) => ({ key, field })) } : {}),
    }];
  });
}

export async function refreshOpenModulesCache(database: Database, cache: Cache) {
  await refreshModuleCatalog(database, cache);
}

async function findRoute(database: Database, cache: Cache | undefined, path: string, withFields = false,
  moduleCatalog = createModuleCatalogReader(database, cache), prefetchedModules?: string | null, signal?: AbortSignal) {
  const db = orm(database);
  const pendingCatalog = prefetchedModules === undefined ? undefined : moduleCatalog(prefetchedModules);
  void pendingCatalog?.catch(() => undefined);
  const row = await db
    .table("cms_pages")
    .project(
      { expression: expr.col("id"), as: "page_id" },
      { expression: expr.col("status"), as: "page_status" },
      expr.col("template_key"),
      expr.col("route_prefix"),
      expr.col("route_key"),
      expr.col("content_json"),
      expr.col("module_id"),
    )
    .where(expr.eq(expr.col("route_path"), path))
    .limit(1)
    .first<{
      page_id: string;
      page_status: string;
      template_key: string;
      route_prefix: string;
      route_key: string;
      content_json: string | null;
      module_id: string;
    }>();
  signal?.throwIfAborted();
  if (!row) return null;
  const pageContent = parseJson(row.content_json == null ? "{}" : String(row.content_json));
  const initialRecords = cache && !cache.readsKeysIndividually
    ? cache.getMany([entryPageCacheKey(row.page_id), pageCacheKey(row.page_id), ...(pendingCatalog ? [] : [moduleCatalogKey()])]).catch(() => [])
    : undefined;
  const remembered = (async () => {
    const records = await initialRecords;
    await rememberPageRecord(cache, row.page_id, {
      routePath: path,
      routeKey: row.route_key,
      routePrefix: row.route_prefix,
      templateKey: row.template_key,
      status: row.page_status,
      content: pageContent,
    }, records?.[1]);
  })();
  void remembered.catch(() => undefined);
  const [catalog, cachedRecords] = await Promise.all([
    pendingCatalog ?? (initialRecords ? initialRecords.then((records) => moduleCatalog(records[2])) : moduleCatalog()),
    initialRecords,
  ]);
  signal?.throwIfAborted();
  const modules = new Map(catalog.map((module) => [module.id, module]));
  const module = modules.get(row.module_id);
  if (!module) {
    await remembered;
    return null;
  }
  const storage = entryStorageFromRow({ key: module.key, fixed_schema_json: module.fixedSchemaJson, entity_active: module.entityActive ? 1 : 0 });
  const readEntry = storage
    ? readEntryPageRecord(database, cache, storage.layout, row.module_id, row.page_id, cachedRecords?.[0])
    : readEntryForPage(database, row.module_id, row.page_id, { key: module.key, entityActive: module.entityActive }).then((found) => found ? {
      id: found.id,
      status: found.status,
      parentEntryId: found.parent_entry_id,
      fields: undefined,
      sourceReady: true,
    } : null);
  const [entry] = await Promise.all([readEntry, remembered]);
  signal?.throwIfAborted();
  if (!entry) return null;
  const parentModule = module.parentKey ? [...modules.values()].find(item => item.key === module.parentKey) : undefined;
  const parent = parentModule && entry.parentEntryId && withFields
    ? (await readModuleEntryRecords(database, cache, parentModule, [entry.parentEntryId])).get(entry.parentEntryId)
    : null;
  const cachedParent = parent?.pageId ? await readPageRecord(database, cache, parent.pageId) : null;
  const parentPage = cachedParent ? pageParameters(cachedParent) : null;
  return {
    pageId: row.page_id,
    pageStatus: row.page_status,
    templateKey: row.template_key,
    pageContent,
    moduleId: module.id,
    moduleKey: module.key,
    moduleName: module.name,
    moduleRoutePrefix: module.routePrefix,
    moduleStatus: module.status,
    entryId: entry.id,
    ...("createdAt" in entry && entry.createdAt ? { entryCreatedAt: entry.createdAt } : {}),
    entryStatus: entry.status,
    parentEntryId: parent?.id ?? null,
    parentRecord: parent ?? null,
    parentModuleId: parentModule?.id ?? null,
    parentModuleKey: parentModule?.key ?? "",
    parentModuleName: parentModule?.name ?? "",
    parentModuleRoutePrefix: parentModule?.routePrefix ?? "",
    entryFields: entry.fields,
    entrySourceReady: entry.sourceReady,
    parentEntryFields: parent?.fields,
    parentEntrySourceReady: parent?.sourceReady ?? true,
    parentPage,
  } satisfies RouteRow;
}

function pageParameters(page: { routePath: string; routeKey: string; routePrefix: string; templateKey: string; status: string; content: JsonValue | null }) {
  const { content: _slots, ...parameters } = page;
  return parameters;
}

function loadedEntryFields(route: RouteRow) {
  const loaded = new Map<string, { fields: Readonly<Record<string, unknown>>; sourceReady: boolean }>();
  if (route.entryFields) loaded.set(route.entryId, { fields: route.entryFields, sourceReady: route.entrySourceReady });
  if (route.parentEntryId && route.parentEntryFields) loaded.set(route.parentEntryId, { fields: route.parentEntryFields, sourceReady: route.parentEntrySourceReady });
  return loaded;
}

async function readTheme(database: Database, siteId: string, themeId: string) {
  const db = orm(database);
  const row = await db
    .table("cms_themes")
    .select("id", "content_json")
    .where("id", themeId)
    .first<{ id: string; content_json: string }>();
  if (!row) return undefined;
  const content = jsonObject(row.content_json);
  if (!content) return undefined;
  return { id: row.id, content };
}

async function readTemplate(database: Database, themeId: string, key: string) {
  const db = orm(database);
  const row = await db
    .table("cms_theme_templates")
    .select("id", "content_json")
    .where("theme_id", themeId)
    .where("key", key)
    .first<{ id: string; content_json: string }>();
  if (!row) return undefined;
  const content = jsonObject(row.content_json);
  if (!content) return undefined;
  return { id: row.id, content };
}

async function readInjections(database: Database, cache?: Cache) {
  const site = await readSiteRecord(cmsConfigFrom(database, cache));
  if (!site) return [];
  const active = site.value.injections.filter((item) => item.status === "active").sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
  const parseBody = (value: JsonValue) => value && typeof value === "object" && !Array.isArray(value) ? value as InjectionBody : undefined;
  const records = await cmsConfigFrom(database).getMany(active.map((item) => cmsInjectionConfigKey(item.id)));
  return active.flatMap((item, index) => {
    const record = records[index];
    const body = record ? parseBody(record.value) : undefined;
    if (!body) return [];
    return [{
      id: item.id,
      domainId: item.domainId,
      snippets: body.snippets,
      subscriptions: Array.isArray(body.subscriptions) ? body.subscriptions : [],
      requiredConsent: body.requiredConsent,
      sortOrder: item.sortOrder,
    }];
  });
}

async function readConsent(database: Database, _siteId: string) {
  const consent = await readConsentRecord(cmsConfigFrom(database));
  return consentDocument(consent?.value);
}

function consentDocument(value: JsonValue | undefined) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

async function readPageSettings(database: Database) {
  const [consent, seo] = await cmsConfigFrom(database).getMany([cmsSiteConsentConfigKey, cmsSiteSeoConfigKey]);
  return { consent: consentDocument(consent?.value), seo: seo && parseSiteSeoDocument(seo.value) };
}

async function readSeoRecipe(database: Database, cache: Cache | undefined, route: Pick<RouteRow, "pageId" | "moduleId">, siteSeoRecord = readCachedSiteSetting(cache, seoCacheKey(), () => readSiteSeoDocument(database)), prefetched: readonly (string | null | undefined)[] = []) {
  const [cachedModules, cachedPage] = prefetched;
  const [moduleCatalog, pageRow, siteSeo] = await Promise.all([
    readSeoModuleCatalog(database, cache, cachedModules),
    readSeoPageRecord(database, cache, route.pageId, cachedPage),
    siteSeoRecord,
  ]);
  const pageContent = jsonObject(pageRow?.contentJson);
  const moduleSeo = moduleCatalog.find((item) => item.moduleId === route.moduleId);
  const moduleContent = jsonObject(moduleSeo?.contentJson ?? null);
  return { template: pageContent ?? moduleContent ?? siteSeo?.content ?? null, pagination: paginationCopy(siteSeo?.content), urlFormat: paginationFormat(siteSeo?.content), pageRow, productSnippetCheck: moduleSeo?.productSnippetCheck };
}

export async function auditSeoRecipe(database: Database, url: URL) {
  const host = await readHost(database, undefined, url.hostname);
  if (!host) return null;
  const { path } = resolveLocale(url.pathname, host);
  const byPath = (address: string) => orm(database)
    .table("cms_pages")
    .selectRaw('id as "pageId", module_id as "moduleId"')
    .whereRaw("route_path=? and status='active'", address)
    .first<Pick<RouteRow, "pageId" | "moduleId">>();
  let route = await byPath(path);
  const paged = !route && paginationPath(path);
  if (paged && paginationFormat((await readSiteSeoDocument(database))?.content) === "path") route = await byPath(paged.base);
  if (!route) return null;
  const { template, productSnippetCheck } = await readSeoRecipe(database, undefined, route);
  return { template, productSnippetCheck, sourceLocale: host.defaultLocale, home: path === "/" };
}

async function readSeo(database: Database, cache: Cache | undefined, locale: string, defaultLocale: string, route: RouteRow, siteSeoRecord: ReturnType<typeof readSiteSeoDocument>, cached: readonly (string | null)[] = []) {
  const [cachedLocale, cachedNoindex, cachedModules, cachedPage, cachedDefaultLocale] = cached;
  const localeRecords = !cache || (cachedLocale === null && cachedNoindex === null && (locale === defaultLocale || cachedDefaultLocale === null))
    ? readColdSeoLocales(database, cache, route.pageId, locale, defaultLocale)
    : Promise.all([
        readSeoLocaleRecord(database, cache, route.pageId, locale, cachedLocale),
        readSeoNoindexLocales(database, cache, route.pageId, cachedNoindex),
      ]).then(([current, noindexLocales]) => ({ current, source: undefined, noindexLocales }));
  const [{ template, pagination, urlFormat, pageRow }, { current, source, noindexLocales }] = await Promise.all([
    readSeoRecipe(database, cache, route, siteSeoRecord, [cachedModules, cachedPage]),
    localeRecords,
  ]);
  const fields = seoLocaleFields(current);
  if (locale !== defaultLocale && ["title", "description", "keywords", "image"].some((key) => !fields[key])) {
    const fallback = source === undefined ? await readSeoLocaleRecord(database, cache, route.pageId, defaultLocale, cachedDefaultLocale) : source;
    return { template, pagination, urlFormat, fields: { ...seoLocaleFields(fallback), ...fields }, noindex: pageRow?.noindex === true, noindexLocales };
  }
  return { template, pagination, urlFormat, fields, noindex: pageRow?.noindex === true, noindexLocales };
}

function seoLocaleFields(localeRow: CachedSeoLocale | null) {
  const fields: Record<string, unknown> = {};
  if (localeRow?.title?.trim()) fields.title = localeRow.title;
  if (localeRow?.description?.trim()) fields.description = localeRow.description;
  if (localeRow?.keywords?.trim()) fields.keywords = localeRow.keywords;
  const image = jsonObject(localeRow?.imageJson);
  const imageRecord = image && typeof image === "object" && !Array.isArray(image) ? image as Readonly<Record<string, JsonValue>> : undefined;
  const imageId = typeof imageRecord?.id === "string" ? imageRecord.id.trim() : "";
  if (imageId) {
    const storedReference = typeof imageRecord?.reference === "string" ? imageRecord.reference.trim() : "";
    fields.image = { id: imageId, reference: storedReference || formatAssetReference("image") };
  }
  return fields;
}

async function readSiteSeoDocument(database: Database) {
  const record = await readVersioned(cmsConfigFrom(database), cmsSiteSeoConfigKey, parseSiteSeoDocument);
  return record?.value;
}

type CachedSeoModule = Readonly<{ moduleId: string; contentJson: string | null; productSnippetCheck?: boolean }>;

async function readSeoModuleCatalog(database: Database, cache: Cache | undefined, prefetched?: string | null) {
  if (cache) {
    const cached = parseSeoModuleCatalog(prefetched === undefined ? await cache.get(seoModuleCatalogKey()) : prefetched);
    if (cached) return cached;
  }
  const db = orm(database);
  const rows = await db
    .table("cms_seo_modules")
    .select("module_id", "content_json", "product_snippet_check")
    .getResult<{ module_id: string; content_json: string | null; product_snippet_check: number }>();
  const catalog = rows.results.map((row) => ({ moduleId: row.module_id, contentJson: row.content_json, productSnippetCheck: Number(row.product_snippet_check) !== 0 }));
  if (cache) await cache.put(seoModuleCatalogKey(), JSON.stringify(catalog));
  return catalog;
}

function parseSeoModuleCatalog(value: string | null): readonly CachedSeoModule[] | undefined {
  if (value === null) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isCachedSeoModule)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function isCachedSeoModule(value: unknown): value is CachedSeoModule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.moduleId === "string" && (row.contentJson === null || typeof row.contentJson === "string");
}

async function readRobotsBody(database: Database, origin: string) {
  const siteSeo = await readSiteSeoDocument(database);
  const text = (siteSeo?.robotsTxt ?? "User-agent: *\nAllow: /\n").replace(/\s*$/, "");
  const withSitemap = /^sitemap:/im.test(text) ? text : `${text}\n\nSitemap: ${origin}/sitemap.xml`;
  return `${withSitemap}\n`;
}

async function readManifestTemplate(database: Database, _siteId: string, _domainId: string) {
  const manifest = await readManifestRecord(cmsConfigFrom(database));
  if (!manifest || manifest.value.status !== "active") return undefined;
  return manifest.value.manifestJson;
}

export function themeLayoutCacheKey(_siteId: string, themeId: string) {
  return `layout:${themeId}`;
}

export function themeTemplateCacheKey(_siteId: string, themeId: string, templateKey: string) {
  return `template:${themeId}:${templateKey}`;
}

export async function refreshThemeDocumentCache(database: Database, cache: Cache, siteId: string, themeId: string, templateKey?: string) {
  const key = templateKey === undefined ? themeLayoutCacheKey(siteId, themeId) : themeTemplateCacheKey(siteId, themeId, templateKey);
  await enqueueCacheKey(cache, key, async () => {
    const document = templateKey === undefined
      ? await readTheme(database, siteId, themeId)
      : await readTemplate(database, themeId, templateKey);
    if (document) await cache.put(key, JSON.stringify(document));
    else {
      await cache.delete(key);
      await cache.delete(key + ":read-fill");
    }
  });
}

export async function refreshThemeDocuments(database: Database, cache: Cache) {
  const db = orm(database);
  const themes = await db.table("cms_themes").select("id").getResult<{ id: string }>();
  const keep = new Set<string>();
  for (const theme of themes.results) {
    keep.add(themeLayoutCacheKey(cmsSiteOwnerId, theme.id));
    await refreshThemeDocumentCache(database, cache, cmsSiteOwnerId, theme.id);
    const db = orm(database);
    const templates = await db
      .table("cms_theme_templates")
      .select("key")
      .where("theme_id", theme.id)
      .getResult<{ key: string }>();
    for (const template of templates.results) {
      keep.add(themeTemplateCacheKey(cmsSiteOwnerId, theme.id, template.key));
      await refreshThemeDocumentCache(database, cache, cmsSiteOwnerId, theme.id, template.key);
    }
  }
  const keys = await (cache.listByPrefix?.(["layout:", "template:"]) ?? cache.list());
  await Promise.all(keys.filter((key) => (key.startsWith("layout:") || key.startsWith("template:")) && !keep.has(key)).map((key) => cache.delete(key)));
}

export async function forgetCachePrefix(cache: Cache, prefix: string) {
  await forgetCachePrefixes(cache, [prefix]);
}

export async function forgetCachePrefixes(cache: Cache, prefixes: readonly string[]) {
  await deleteMatchingCacheKeys(cache, prefixes);
}

const publicScanPrefixes = ["sitemap-scan:", "merchant-feed:"];

export async function forgetPublicScanCache(cache: Cache, keys?: readonly string[]) {
  await deleteMatchingCacheKeys(cache, publicScanPrefixes, keys);
}

export async function forgetRenderedPageDocuments(cache: Cache, hosts: readonly string[], allDocumentHosts = false, keys?: readonly string[]) {
  await deleteMatchingCacheKeys(cache, renderedPagePrefixes(hosts, allDocumentHosts), keys);
}

function renderedPagePrefixes(hosts: readonly string[], allDocumentHosts: boolean) {
  if (allDocumentHosts) return ["route:", "page-document:"];
  const prefixes = [...new Set(hosts.map((host) => normalizeDomainHost(host.trim())).filter(Boolean))].map((host) => `page-document:${host}/`);
  return ["route:", ...prefixes];
}

async function deleteMatchingCacheKeys(cache: Cache, prefixes: readonly string[], keys?: readonly string[]) {
  if (!prefixes.length) return;
  const listed = keys ?? await (cache.listByPrefix?.(prefixes) ?? cache.list());
  const matched = listed.filter(key => prefixes.some(prefix => key.startsWith(prefix)));
  if (matched.length > 0) await Promise.all(matched.map((key) => cache.delete(key)));
}

export function consentCacheKey(siteId: string) {
  return `consent`;
}

export function seoCacheKey() {
  return "seo";
}

export function seoModuleCatalogKey() {
  return "seo-modules";
}

export function injectionsCacheKey(siteId: string) {
  return `injections`;
}

export function manifestCacheKey() {
  return "manifest";
}

export async function refreshManifestCache(database: Database, cache: Cache) {
  const template = await readManifestTemplate(database, cmsSiteOwnerId, "");
  if (template === undefined) await cache.delete(manifestCacheKey());
  else await cache.put(manifestCacheKey(), JSON.stringify(template));
}

export async function refreshConsentCache(database: Database, cache: Cache, siteId: string) {
  const consent = await readConsent(database, siteId);
  await cache.put(consentCacheKey(siteId), JSON.stringify(consent ?? null));
}

export async function refreshInjectionsCache(database: Database, cache: Cache, siteId: string) {
  const rows = await readInjections(database);
  await cache.put(injectionsCacheKey(siteId), JSON.stringify(rows));
}

export async function refreshPublishedConsent(database: Database, cache: Cache, siteId: string) {
  await refreshConsentCache(database, cache, siteId);
  await forgetSitePageDocuments(database, cache, siteId, undefined, { payloadChanged: true, publicFilesChanged: false });
}

export async function refreshPublishedSeo(database: Database, cache: Cache, options?: CacheRefreshOptions) {
  const siteSeo = await readSiteSeoDocument(database);
  await cache.put(seoCacheKey(), JSON.stringify(siteSeo ?? null));
  await refreshPublishedModuleSeo(database, cache);
  if (options?.renderedDocuments !== false) await forgetSitePageDocuments(database, cache, undefined, undefined, { payloadChanged: true });
}

export async function refreshPublishedModuleSeo(database: Database, cache: Cache) {
  const catalog = await readSeoModuleCatalog(database, undefined);
  await cache.put(seoModuleCatalogKey(), JSON.stringify(catalog));
}

export async function forgetSitePageDocuments(database: Database, cache: Cache, _siteId?: string, keys?: readonly string[], options?: { payloadChanged?: boolean; publicFilesChanged?: boolean }) {
  if (options?.publicFilesChanged !== false) await invalidatePublicFiles(database);
  if (options?.payloadChanged) await advancePageDocumentGeneration(cache);
  const domains = await readDomainsRecord(cmsConfigFrom(database));
  const hosts = domains.value.items.map((domain) => domain.host);
  await deleteMatchingCacheKeys(cache, [...renderedPagePrefixes(hosts, false), ...publicScanPrefixes], keys);
}

export async function advancePageDocumentGeneration(cache: Cache, database?: Database) {
  if (database) await invalidatePublicFiles(database);
  await Promise.all([
    cache.put(documentGenerationKey, crypto.randomUUID()),
    cache.delete(sitemapScanCacheKey(cmsSiteOwnerId)),
  ]);
}

export async function invalidateTranslatedPageDocuments(_database: Database, cache: Cache) {
  await cache.put(documentGenerationKey, crypto.randomUUID());
}

export async function invalidateTranslationLocales(cache: Cache, locales: readonly string[]) {
  if (!locales.length) return;
  const generation = crypto.randomUUID();
  await Promise.all([...new Set(locales.map(locale => locale.toLowerCase()))].map(locale =>
    cache.put(translationLocaleGenerationKey(locale), generation)));
  return generation;
}

export async function publicRowSiteId(database: Database, table: "cms_route_redirects" | "cms_files" | "cms_modules", id: string) {
  const db = orm(database);
  const row = await db.table(table).select("id").where("id", id).first();
  return row ? cmsSiteOwnerId : undefined;
}

export async function advancePublishedThemeGeneration(database: Database, cache: Cache, themeId: string) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (site?.value.publishedThemeId !== themeId) return false;
  await advancePageDocumentGeneration(cache);
  return true;
}

export async function forgetPublishedPageDocuments(database: Database, cache: Cache, siteId: string, themeId: string) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (site?.value.publishedThemeId !== themeId) return;
  await forgetSitePageDocuments(database, cache, siteId);
}

type CacheRefreshOptions = Readonly<{ renderedDocuments?: boolean; allDocumentHosts?: boolean }>;

export async function refreshPublicHostCache(database: Database, cache: Cache, _siteId: string, previousHosts: readonly string[] = [], options?: CacheRefreshOptions) {
  const domains = await readDomainsRecord(cmsConfigFrom(database));
  const current = [...new Set(domains.value.items.map((domain) => normalizeDomainHost(domain.host.trim())).filter(Boolean))];
  const previous = [...new Set(previousHosts.map((host) => normalizeDomainHost(host.trim())).filter(Boolean))];
  const removed = previous.filter((host) => !current.includes(host));
  const publishDocuments = options?.renderedDocuments !== false;
  const generation = publishDocuments ? crypto.randomUUID() : undefined;
  if (generation) {
    await invalidatePublicFiles(database);
    await cache.put(localeRoutingCacheGenerationKey, generation);
  }
  const localeGeneration = generation ?? await cache.get(localeRoutingCacheGenerationKey);
  await Promise.all(removed.map((host) => cache.delete(publicHostCacheKey(host))));
  await Promise.all(current.map(async (host) => {
    const loaded = await loadHost(database, undefined, host);
    const key = publicHostCacheKey(host);
    if (!loaded) await cache.delete(key);
    else await cache.put(key, JSON.stringify({ ...loaded, localeGeneration }));
  }));
  if (!publishDocuments) return;
  const hosts = [...new Set([...current, ...removed])];
  await deleteMatchingCacheKeys(cache, [...renderedPagePrefixes(hosts, options?.allDocumentHosts === true), ...publicScanPrefixes]);
}

async function editorTicketAllowsPreviewHost(
  cache: Cache | undefined,
  themeKey: string | undefined,
  ticket: string | undefined,
  origin: string | undefined,
) {
  if (!cache || !ticket || !origin) return false;
  const editor = await verifyEditorTicket(cache, themeKey, {
    ticket,
    permission: "preview",
    webOrigin: origin,
  });
  return editor.valid;
}

async function readHost(database: PublicPageDatabase, cache: Cache | undefined, host: string, prefetched?: readonly (string | null)[],
  captureLayout?: (layout: RoutingLayout) => void) {
  if (!cache) return loadHost(await pageDatabase(database), undefined, host);
  const key = publicHostCacheKey(host);
  const [serialized, localeGeneration] = prefetched ?? await cache.getMany([key, localeRoutingCacheGenerationKey]);
  const cached = parseCachedHost(serialized, localeGeneration);
  if (cached) return cached;
  if (serialized === null && cache.putIfAbsent) {
    let currentGeneration = localeGeneration;
    return refillPublicRouting(cache, key, async () => {
      const [current, generation] = await cache.getMany([key, localeRoutingCacheGenerationKey]);
      currentGeneration = generation;
      return parseCachedHost(current, generation);
    }, async () => {
      const loaded = await loadHost(await pageDatabase(database), cache, host, Boolean(currentGeneration), captureLayout);
      return loaded ? { ...loaded, localeGeneration: currentGeneration } : undefined;
    }, loaded => Boolean(loaded?.themeId));
  }
  const loaded = await loadHost(await pageDatabase(database), cache, host, Boolean(localeGeneration), captureLayout);
  if (!loaded) return undefined;
  const versioned = { ...loaded, localeGeneration };
  if (loaded.themeId) await cache.put(key, JSON.stringify(versioned));
  return versioned;
}

function parseCachedHost(serialized: string | null | undefined, localeGeneration: string | null | undefined) {
  const cached = parseJson(serialized ?? null) as HostRow | undefined;
  if (cached?.siteId && (cached.localeGeneration ?? null) === (localeGeneration ?? null) &&
      typeof cached.defaultCurrency === "string" && cached.localeRouting && Array.isArray(cached.localeHosts) &&
      "documentLocale" in cached && "pendingRecoveryTemplates" in cached && "recoveryEnabled" in cached && Array.isArray(cached.recoverySources)) return { ...cached, localeGeneration };
}

async function loadHost(database: Database, cache: Cache | undefined, host: string, requireCurrentLocales = false,
  captureLayout?: (layout: RoutingLayout) => void): Promise<HostRow | undefined> {
  const config = cmsConfigFrom(database, requireCurrentLocales ? undefined : cache);
  const { site, domains } = await readSiteAndDomains(config);
  const domain = domains.value.items.find((item) => item.host === host);
  if (!site || !domain) return undefined;
  const themeId = site.value.publishedThemeId;
  const layoutKey = themeId ? themeLayoutCacheKey(cmsSiteOwnerId, themeId) : undefined;
  const [publishedLayout, layoutGeneration] = layoutKey && cache && !cache.readsKeysIndividually && captureLayout
    ? await cache.getMany([layoutKey, documentGenerationKey]).catch(() => [])
    : [];
  const theme = themeId && layoutKey
    ? await readCached(cache, layoutKey, () => readTheme(database, cmsSiteOwnerId, themeId), publishedLayout)
    : undefined;
  if (theme && layoutGeneration !== undefined) {
    captureLayout?.({ theme, generation: layoutGeneration, publishedCacheMiss: publishedLayout === null });
  }
  const locale = unprefixedLocale({ domainLocale: domain.defaultLocale, defaultLocale: site.value.defaultLocale, supportedLocales: site.value.supportedLocales });
  return {
    documentLocale: site.value.status === "active" && theme && canonicalPolicyPublishesValue(domain.canonicalPolicy) ? locale : null,
    domainId: domain.id,
    siteId: cmsSiteOwnerId,
    host: domain.host,
    domainLocale: domain.defaultLocale,
    canonicalPolicy: domain.canonicalPolicy,
    redirectTo: domain.redirectTo,
    redirectStatus: domain.redirectStatusCode,
    recoveryEnabled: domain.recoveryEnabled,
    pendingRecoveryTemplates: domains.value.items.flatMap(item =>
      item.canonicalPolicy === "alias" && item.redirectStatusCode === 301 && item.redirectTo && readSavedDomainTemplate(item.redirectTo).host === domain.host
        ? [item.redirectTo] : []),
    recoverySources: recoverySourcesFor(domain, domains.value.items),
    siteStatus: site.value.status,
    defaultLocale: site.value.defaultLocale.toLowerCase(),
    defaultCurrency: site.value.defaultCurrency.toUpperCase(),
    supportedLocales: site.value.supportedLocales.map((item) => item.toLowerCase()),
    localeRouting: site.value.localeRouting,
    localeHosts: localeHostsFor(domains.value.items, site.value.defaultLocale, site.value.supportedLocales),
    publishedThemeId: site.value.publishedThemeId,
    themeId: theme?.id ?? null,
  };
}

async function acceptPreview(
  database: PublicPageDatabase,
  cache: Cache | undefined,
  host: HostRow,
  ticket: string | undefined,
  record: Awaited<ReturnType<typeof readPreviewTicket>>,
) {
  if (!cache || !ticket || !record || record.siteId !== host.siteId) return { themeId: undefined as string | undefined, noStore: false, ticket: undefined as string | undefined };
  const theme = await readCached(cache, themeLayoutCacheKey(host.siteId, record.themeId), async () => readTheme(await pageDatabase(database), host.siteId, record.themeId));
  if (!theme) return { themeId: undefined, noStore: false, ticket: undefined };
  return { themeId: theme.id, noStore: true, ticket };
}

export function redirectCatalogKey() {
  return "redirects";
}

export function filePathCatalogKey() {
  return "file-paths";
}

export async function refreshPublicPathCatalogs(database: Database, cache: Cache, scope?: "files" | "redirects") {
  if (scope === "files") {
    await cache.put(filePathCatalogKey(), JSON.stringify(await loadFilePathCatalog(database)));
    return;
  }
  if (scope === "redirects") {
    await cache.put(redirectCatalogKey(), JSON.stringify(await loadRedirectCatalog(database)));
    return;
  }
  const reads = database.batchConcurrentReads?.() ?? database;
  const [redirects, files] = await Promise.all([
    loadRedirectCatalog(reads),
    loadFilePathCatalog(reads),
  ]);
  await cache.put(redirectCatalogKey(), JSON.stringify(redirects));
  await cache.put(filePathCatalogKey(), JSON.stringify(files));
}

type CachedRedirect = Readonly<{ host: string | null; fromPath: string; toPath: string; statusCode: number }>;
type CachedFilePath = Readonly<{ id: string; domainId: string | null; path: string; updatedAt: string }>;

async function readRedirect(database: PublicPageDatabase, cache: Cache | undefined, _siteId: string, path: string, host: string, prefetched?: string | null) {
  const rows = await readRedirectCatalog(database, cache, prefetched);
  const matched = rows.filter((row) => row.fromPath === path && (row.host === null || row.host === host));
  matched.sort((left, right) => Number(left.host === null) - Number(right.host === null));
  const row = matched[0];
  return row ? { toPath: row.toPath, statusCode: row.statusCode } : undefined;
}

async function readRedirectCatalog(database: PublicPageDatabase, cache: Cache | undefined, prefetched?: string | null) {
  return readPublicRoutingCatalog(cache, redirectCatalogKey(), prefetched, parseRedirectCatalog, () => loadRedirectCatalog(database));
}

async function loadRedirectCatalog(database: PublicPageDatabase, paths?: readonly string[]) {
  const db = orm(await pageDatabase(database));
  const query = db
    .table("cms_route_redirects")
    .select("host", "from_path", "to_path", "status_code")
    .where("status", "active");
  const rows = await (paths ? query.whereIn("from_path", [...new Set(paths)]) : query)
    .getResult<{ host: string | null; from_path: string; to_path: string; status_code: number }>();
  return rows.results.map((row) => ({
    host: row.host,
    fromPath: row.from_path,
    toPath: row.to_path,
    statusCode: row.status_code,
  }));
}

function parseRedirectCatalog(value: string | null): CachedRedirect[] | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isCachedRedirect)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function isCachedRedirect(value: unknown): value is CachedRedirect {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as { host?: unknown; fromPath?: unknown; toPath?: unknown; statusCode?: unknown };
  return (row.host === null || typeof row.host === "string")
    && typeof row.fromPath === "string"
    && typeof row.toPath === "string"
    && typeof row.statusCode === "number";
}

async function readSiteFile(database: PublicPageDatabase, cache: Cache | undefined, _siteId: string, domainId: string, path: string, prefetched?: string | null) {
  const paths = await readFilePathCatalog(database, cache, prefetched);
  const matched = paths.filter((row) => row.path === path && (row.domainId === null || row.domainId === domainId));
  matched.sort((left, right) => {
    const domain = Number(left.domainId === null) - Number(right.domainId === null);
    if (domain) return domain;
    return left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0;
  });
  const found = matched[0];
  if (!found) return undefined;
  const db = orm(await pageDatabase(database));
  const row = await db
    .table("cms_files")
    .select("content_json", "content_type")
    .where("id", found.id)
    .first<{ content_json: string; content_type: string | null }>();
  if (!row) return undefined;
  try {
    return { content: siteFileContent(JSON.parse(row.content_json)), contentType: row.content_type };
  } catch {
    return { content: undefined, contentType: row.content_type };
  }
}

async function readFilePathCatalog(database: PublicPageDatabase, cache: Cache | undefined, prefetched?: string | null) {
  return readPublicRoutingCatalog(cache, filePathCatalogKey(), prefetched, parseFilePathCatalog, () => loadFilePathCatalog(database));
}

async function loadFilePathCatalog(database: PublicPageDatabase, paths?: readonly string[]) {
  const db = orm(await pageDatabase(database));
  const query = db
    .table("cms_files")
    .select("id", "domain_id", "path", "updated_at");
  const rows = await (paths ? query.whereIn("path", [...new Set(paths)]) : query)
    .getResult<{ id: string; domain_id: string | null; path: string; updated_at: string }>();
  return rows.results.map((row) => ({
    id: row.id,
    domainId: row.domain_id,
    path: row.path,
    updatedAt: row.updated_at,
  }));
}

async function readPublicRoutingCatalog<T>(cache: Cache | undefined, key: string, prefetched: string | null | undefined, parse: (value: string | null) => T | undefined, load: () => Promise<T>): Promise<T> {
  if (!cache) return load();
  const serialized = prefetched === undefined ? await cache.get(key) : prefetched;
  const cached = parse(serialized);
  if (cached !== undefined) return cached;
  if (serialized === null && cache.putIfAbsent) {
    return refillPublicRouting(cache, key, async () => parse(await cache.get(key)), load);
  }
  const value = await load();
  await cache.put(key, JSON.stringify(value));
  return value;
}

async function refillPublicRouting<T>(cache: Cache, key: string, read: () => Promise<T | undefined>, load: () => Promise<T>,
  cacheable: (value: T) => boolean = value => value !== undefined): Promise<T> {
  const leaseKey = `public-routing-refill:${key}`;
  const waitMs = 5_000;
  const deadline = performance.now() + waitMs;
  const release = await cache.acquireLease?.(leaseKey, waitMs).catch(() => undefined);
  if (release === null) await waitForCacheLeaseRelease(cache, leaseKey, deadline).catch(() => undefined);
  const readStored = () => read().catch(() => undefined);
  try {
    const cached = await readStored();
    if (cached !== undefined) return cached;
    const value = await load();
    if (cacheable(value) && await cache.putIfAbsent?.(key, JSON.stringify(value)).catch(() => undefined) === false) {
      return await readStored() ?? value;
    }
    return value;
  } finally {
    await release?.().catch(() => undefined);
  }
}

function parseFilePathCatalog(value: string | null): CachedFilePath[] | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isCachedFilePath)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function isCachedFilePath(value: unknown): value is CachedFilePath {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as { id?: unknown; domainId?: unknown; path?: unknown; updatedAt?: unknown };
  return typeof row.id === "string"
    && (row.domainId === null || typeof row.domainId === "string")
    && typeof row.path === "string"
    && typeof row.updatedAt === "string";
}

async function renderFile(
  database: Database,
  host: HostRow,
  locale: string,
  path: string,
  content: CmsSiteFileContent,
  contentType: string | null,
  cacheMode: PublicPageCache,
  publicStorageBase?: string,
  localePrefixed = false,
): Promise<PublicPagePayload | undefined> {
  const action = siteFilePublicAction(content, contentType, hasHeaderBreak);
  if (!action) return undefined;
  const prefixed = localePrefixed ? { localePrefixed: true as const } : {};
  if (action.action === "redirect") {
    return { kind: "redirect", status: 302, location: action.url, siteId: host.siteId, locale, cache: cacheMode, translationComplete: true };
  }
  if (action.action === "asset") {
    const address = await fileAddress(database, host.siteId, action.id, publicStorageBase);
    if (!address) return undefined;
    return { kind: "file", status: 200, path, contentType: action.contentType, read: { address }, siteId: host.siteId, locale, ...prefixed, cache: cacheMode, translationComplete: true };
  }
  return { kind: "file", status: 200, path, contentType: action.contentType, body: action.text, siteId: host.siteId, locale, ...prefixed, cache: cacheMode, translationComplete: true };
}

async function fileAddress(database: Database, siteId: string, assetId: string, publicStorageBase?: string) {
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .as("e")
    .project(expr.col("e.resource_id"), expr.col("s.provider_key"))
    .join(
      "cms_asset_sources",
      "s",
      expr.all(
        expr.eq(expr.col("s.id"), expr.col("e.source_id")),
        expr.eq(expr.col("s.status"), "active"),
      ),
    )
    .where(expr.all(expr.eq(expr.col("e.id"), assetId), expr.eq(expr.col("e.status"), "active")))
    .first<{ resource_id: string; provider_key: string }>();
  if (!row) return undefined;
  const addressKind = assetResourceDriverAddress(assetProvider(row.provider_key).resourceDriverKey);
  if (addressKind === "resource") return row.resource_id;
  if (addressKind !== "storage") return undefined;
  const entry = await findPublicMountedStorageEntry(database, { id: row.resource_id, mountKey: siteStorageMountKey() });
  if (!entry?.storageKey || !entry.deliveryPath) return undefined;
  return publicStorageFileUrl(publicStorageBase, entry.storageKey, entry.deliveryPath);
}

function splitPublicLocale(path: string, supported: readonly string[]) {
  const first = publicLocalePathPrefix(path);
  if (!first || !supported.includes(first)) return undefined;
  const rest = path.slice(first.length + 1);
  return { locale: first, path: rest === "" ? "/" : rest === "/" ? path : rest };
}

function resolveLocale(path: string, host: Pick<HostRow, "localeRouting" | "supportedLocales" | "domainLocale" | "defaultLocale">) {
  if (host.localeRouting === "host") return { locale: unprefixedLocale(host), path, prefixed: false };
  const split = splitPublicLocale(path, host.supportedLocales.map((item) => item.toLowerCase()));
  if (!split) return { locale: unprefixedLocale(host), path, prefixed: false };
  return { locale: split.locale, path: split.path, prefixed: true };
}

type ErrorTemplateContext = Readonly<{
  moduleCatalog?: ModuleCatalogReader;
  themeId?: string | null;
  translation?: PublicPageTranslation;
  publicStorageBase?: string;
  ticket?: string;
  place?: ConsentPlace;
  omitInjections?: boolean;
}>;

async function readPublishedSite(database: Database, cache: Cache | undefined): Promise<HostRow | undefined> {
  try {
    const config = cmsConfigFrom(database, cache);
    const { site, domains } = await readSiteAndDomains(config);
    if (!site) return undefined;
    const themeId = site.value.publishedThemeId;
    const theme = themeId
      ? await orDefault(readCached(cache, themeLayoutCacheKey(cmsSiteOwnerId, themeId), () => readTheme(database, cmsSiteOwnerId, themeId)), undefined)
      : undefined;
    return {
      domainId: "",
      siteId: cmsSiteOwnerId,
      host: "",
      domainLocale: null,
      canonicalPolicy: "independent",
      redirectTo: null,
      redirectStatus: null,
      recoveryEnabled: false,
      pendingRecoveryTemplates: [],
      recoverySources: [],
      siteStatus: site.value.status,
      defaultLocale: site.value.defaultLocale.toLowerCase(),
      defaultCurrency: site.value.defaultCurrency.toUpperCase(),
      supportedLocales: site.value.supportedLocales.map((item) => item.toLowerCase()),
      localeRouting: site.value.localeRouting,
      localeHosts: localeHostsFor(domains.value.items, site.value.defaultLocale, site.value.supportedLocales),
      publishedThemeId: site.value.publishedThemeId,
      themeId: theme?.id ?? null,
    };
  } catch {
    return undefined;
  }
}

async function errorPayload(
  database: Database,
  cacheStore: Cache | undefined,
  status: 404 | 503,
  reason: string,
  cacheMode: PublicPageCache,
  host?: HostRow,
  locale?: string,
  localePrefixed = false,
  acceptedPreview = false,
  resources?: ErrorTemplateContext,
): Promise<PublicPagePayload> {
  const previewTicket = acceptedPreview ? resources?.ticket : undefined;
  const siteHost = host ?? await readPublishedSite(database, cacheStore);
  const publicLocale = siteHost ? locale ?? unprefixedLocale(siteHost) : undefined;
  const base = { kind: "error" as const, status, reason, cache: cacheMode, translationComplete: true as const, consent: false as const, ...(acceptedPreview ? { preview: true as const, ...(previewTicket ? { previewTicket } : {}) } : {}), ...(siteHost && publicLocale ? { siteId: siteHost.siteId, locale: publicLocale, localeRouting: siteHost.localeRouting, localeHosts: siteHost.localeHosts } : {}), ...(localePrefixed ? { localePrefixed: true } : {}) };
  if (!siteHost) return base;
  const themeId = resources?.themeId || siteHost.themeId || undefined;
  const skipInjections = acceptedPreview || resources?.omitInjections === true;
  const render = (documentGeneration?: string | null) => errorTemplateResources(database, cacheStore, siteHost,
    publicLocale ?? siteHost.defaultLocale, themeId, skipInjections, resources, documentGeneration);
  const rendered = cacheStore && status === 404 && cacheMode === "public" && themeId && publicLocale && !skipInjections &&
      !readQueryMemo()?.documentCandidate
    ? await readSharedErrorTemplateResources(cacheStore, siteHost, themeId, publicLocale, resources?.publicStorageBase, render)
    : await render();
  return {
    ...base,
    ...(themeId ? { themeId } : {}),
    layout: rendered.layout,
    injections: rendered.injections,
    fields: rendered.fields,
    refs: rendered.refs,
    templateKey: errorTemplateKey,
    template: rendered.template,
    defaultLocale: siteHost.defaultLocale,
    supportedLocales: siteHost.supportedLocales,
    domainLocale: siteHost.domainLocale?.trim().toLowerCase() || null,
    translationComplete: rendered.complete,
  };
}

async function errorTemplateResources(database: Database, cache: Cache | undefined, host: HostRow, locale: string,
  themeId: string | undefined, skipInjections: boolean, resources?: ErrorTemplateContext, documentGeneration?: string | null) {
  const emptyDocument: JsonValue = { slots: {} };
  let loaded = true;
  const recover = <T>(pending: Promise<T>, fallback: T): Promise<T> => pending.catch(() => {
    loaded = false;
    return fallback;
  });
  const [theme, template, injections, fields] = await Promise.all([
    themeId ? recover(readCached(cache, themeLayoutCacheKey(host.siteId, themeId), () => readTheme(database, host.siteId, themeId)), undefined) : undefined,
    themeId ? recover(readCached(cache, themeTemplateCacheKey(host.siteId, themeId, errorTemplateKey), () => readTemplate(database, themeId, errorTemplateKey)), undefined) : undefined,
    skipInjections
      ? Promise.resolve([])
      : recover(readCached(cache, injectionsCacheKey(host.siteId), () => readInjections(database, cache)).then((rows) =>
        rows.filter((row) => row.domainId === null || row.domainId === host.domainId).map(({ domainId: _domainId, ...row }) => row),
      ), []),
    recover(readFields(database, [{ ownerId: host.siteId, scope: "site" }], cache), []),
  ]);
  const rendered = await renderErrorDocuments(database, cache, host, locale, themeId, theme?.content ?? emptyDocument, template, fields,
    resources, documentGeneration);
  return { ...rendered, injections, shareable: loaded && rendered.complete && rendered.resolved };
}

async function readSharedErrorTemplateResources(cache: Cache, host: HostRow, themeId: string, locale: string, storageBase: string | undefined,
  load: (documentGeneration?: string | null) => ReturnType<typeof errorTemplateResources>) {
  const keys = [documentGenerationKey, entryDocumentGenerationKey, localeRoutingCacheGenerationKey, translationLocaleGenerationKey(locale)];
  const generations = await cache.getMany(keys).catch(() => undefined);
  if (generations?.length !== keys.length) return load();
  const identity = JSON.stringify([host.siteId, host.host, host.domainId, themeId, locale, storageBase, generations]);
  const key = "public-error-template:v1:" + createHash("sha256").update(identity).digest("hex");
  const cached = await readStoredJson<Awaited<ReturnType<typeof errorTemplateResources>>>(cache, key).catch(() => undefined);
  if (cached?.found) return cached.value;
  const rendered = await load(generations[0]);
  if (rendered.shareable) {
    const body = JSON.stringify(rendered);
    if (new TextEncoder().encode(body).byteLength <= 1024 * 1024) {
      const store = cache.put(key, body, { expirationTtl: 60 }).catch(() => undefined);
      const waitUntil = readWorkersRequestWaitUntil();
      if (waitUntil) waitUntil(store);
      else await store;
    }
  }
  return rendered;
}

async function renderErrorDocuments(
  database: Database,
  cacheStore: Cache | undefined,
  host: HostRow,
  locale: string,
  themeId: string | undefined,
  layoutSource: JsonValue,
  template: Readonly<{ id: string; content: JsonValue }> | undefined,
  fields: Awaited<ReturnType<typeof readFields>>,
  resources: ErrorTemplateContext | undefined,
  documentGeneration?: string | null,
) {
  const emptyDocument: JsonValue = { slots: {} };
  const templateSource = template?.content ?? emptyDocument;
  const fallback = {
    layout: layoutSource,
    template: templateSource,
    fields: presentErrorFields(fields),
    refs: {} as PublicRefs,
    complete: locale === host.defaultLocale,
    resolved: false,
  };
  try {
    const translation = await openPublicTranslation(resources?.translation, host, locale);
    const layoutKey = themeId ? layoutDetailBase(host.siteId, themeId) : undefined;
    const detailKey = themeId && template ? templateDetailBase(host.siteId, themeId, template.id) : undefined;
    const keys = [layoutKey, detailKey].filter((key): key is string => Boolean(key));
    const [translated, fieldsComplete] = await Promise.all([
      translatePageDocuments(database, translation, host, locale, keys),
      overlayLocalizedFields(database, translation, host, locale, fields),
    ]);
    const layout = translatedDocument(layoutKey ? translated.value(layoutKey) : undefined, layoutSource) ?? emptyDocument;
    const content = translatedDocument(detailKey ? translated.value(detailKey) : undefined, templateSource) ?? emptyDocument;
    const types = cmsTypes();
    const refs = await resolvePublicRefs({
      database,
      cache: cacheStore,
      moduleCatalog: resources?.moduleCatalog,
      translation,
      host,
      locale,
      catalog: types,
      followEntryPages: false,
      entryGeneration: documentGeneration ?? undefined,
      assetBundleGeneration: database.batchConcurrentReads ? documentGeneration : undefined,
      ...(resources?.publicStorageBase ? { publicStorageBase: resources.publicStorageBase } : {}),
      initial: [
        ...collectRefs([layout, content], types.matches),
        ...fields.flatMap((field) => [
          ...collectKnownFieldRefs(field.source, field.fieldType, types.embeds, types.matches),
          ...collectKnownFieldRefs(field.value, field.fieldType, types.embeds, types.matches),
        ]),
      ],
    });
    return {
      layout,
      template: content,
      fields: presentErrorFields(fields),
      refs: refs.refs,
      complete: translated.complete && fieldsComplete && refs.complete,
      resolved: true,
    };
  } catch {
    return fallback;
  }
}

function presentErrorFields(fields: Awaited<ReturnType<typeof readFields>>) {
  try {
    return presentFields(fields);
  } catch {
    return {};
  }
}

async function orDefault<T>(load: Promise<T>, fallback: T): Promise<T> {
  try {
    return await load;
  } catch {
    return fallback;
  }
}

function storedAnalyticsConsent(consent: JsonValue | null | undefined): CmsAnalyticsConsentRequirement {
  return consentVersionValue(consent) > 0 ? "required" : "exempt";
}

function consentVersionValue(consent: JsonValue | null | undefined) {
  if (!consent || typeof consent !== "object" || Array.isArray(consent)) return 0;
  const version = Number((consent as { version?: unknown }).version);
  return Number.isInteger(version) && version > 0 ? version : 0;
}

async function readExpiring<T>(cache: Cache | undefined, key: string, load: () => Promise<T>, expirationTtl = publicScanCacheTtl): Promise<T> {
  if (!cache) return load();
  const hit = await readStoredJson<T>(cache, key);
  if (hit.found) return hit.value;
  return flight(cache, key, async () => {
    const again = await readStoredJson<T>(cache, key);
    if (again.found) return again.value;
    const value = await load();
    await cache.put(key, JSON.stringify(value), { expirationTtl });
    return value;
  });
}

function flight<T>(cache: Cache, key: string, load: () => Promise<T>): Promise<T> {
  const flights = expiringFlights.get(cache) ?? new Map<string, Promise<unknown>>();
  if (!expiringFlights.has(cache)) expiringFlights.set(cache, flights);
  return singleflight(flights as Map<string, Promise<T>>, key, load);
}

async function readStoredJson<T>(cache: Cache, key: string, prefetched?: string | null): Promise<{ found: true; value: T } | { found: false }> {
  const cached = prefetched === undefined ? await cache.get(key) : prefetched;
  if (cached === null) return { found: false };
  try {
    return { found: true, value: JSON.parse(cached) as T };
  } catch {
    return { found: false };
  }
}

function readFillCacheKey(key: string) {
  return key + ":read-fill";
}

type PageResourceRecheck = (key: string, fillKey: string) => Promise<readonly (string | null | undefined)[]>;

function createPageResourceRecheck(cache: Cache): PageResourceRecheck {
  let pending: { keys: string[]; values: Promise<readonly (string | null)[]> } | undefined;
  return async (key, fillKey) => {
    if (!pending) {
      const keys: string[] = [];
      const values = Promise.resolve().then(() => {
        pending = undefined;
        return cache.getMany(keys);
      }).catch(() => []);
      pending = { keys, values };
    }
    const batch = pending;
    const index = batch.keys.push(key, fillKey) - 2;
    const values = await batch.values;
    return [values[index], values[index + 1]];
  };
}

function recheckPageResource(cache: Cache, key: string, fillKey: string, recheck?: PageResourceRecheck) {
  if (recheck) return recheck(key, fillKey);
  return cache.readsKeysIndividually ? [] : cache.getMany([key, fillKey]).catch(() => []);
}

async function readCachedSiteSetting<T>(cache: Cache | undefined, key: string, load: () => Promise<T | undefined>, prefetched?: string | null, prefetchedFill?: string | null, recheck?: PageResourceRecheck): Promise<T | undefined> {
  if (!cache) return load();
  const cached = await readStoredJson<T | null>(cache, key, prefetched);
  if (cached.found) return cached.value ?? undefined;
  if (prefetchedFill === "null") return undefined;
  const fillKey = readFillCacheKey(key);
  return enqueueCacheKey(cache, key, async () => {
    const [publishedValue, fillValue] = await recheckPageResource(cache, key, fillKey, recheck);
    const published = await readStoredJson<T | null>(cache, key, publishedValue);
    if (published.found) return published.value ?? undefined;
    if ((fillValue === undefined ? await cache.get(fillKey) : fillValue) === "null") return undefined;
    const value = await load();
    if (value === undefined) await cache.put(fillKey, "null", { expirationTtl: publicScanCacheTtl }).catch(() => undefined);
    return value;
  });
}

async function readCached<T>(cache: Cache | undefined, key: string, load: () => Promise<T>, prefetched?: string | null, recheck?: PageResourceRecheck): Promise<T> {
  if (!cache) return load();
  const cached = await readStoredJson<T>(cache, key, prefetched);
  if (cached.found) return cached.value;
  const separateFill = key.startsWith("layout:") || key.startsWith("template:");
  const fillKey = separateFill ? readFillCacheKey(key) : key;
  return enqueueCacheKey(cache, key, async () => {
    const [publishedValue, fillValue] = separateFill ? await recheckPageResource(cache, key, fillKey, recheck) : [];
    const filled = await readStoredJson<T>(cache, key, publishedValue);
    if (filled.found) return filled.value;
    if (separateFill) {
      const cold = await readStoredJson<T>(cache, fillKey, fillValue);
      if (cold.found) return cold.value;
    }
    const value = await load();
    if (value !== undefined) await cache.put(fillKey, JSON.stringify(value), separateFill ? { expirationTtl: publicScanCacheTtl } : undefined);
    return value;
  });
}

function jsonObject(value: string | null | unknown): JsonValue | undefined {
  const parsed = parseJson(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return parsed;
}

function parseJson(value: string | null | unknown): JsonValue {
  if (typeof value !== "string" || !value) return null;
  try {
    return JSON.parse(value) as JsonValue;
  } catch {
    return null;
  }
}

const recoveryQuery = "restore";

function recoverySourcesFor(domain: { host: string }, items: readonly { host: string; recoveryEnabled: boolean; redirectTo: string | null }[]) {
  return items.flatMap(item => item.recoveryEnabled && item.redirectTo && readSavedDomainTemplate(item.redirectTo).host === domain.host
    ? [{ host: item.host, redirectTo: item.redirectTo }] : []);
}

function domainRecoveryRedirect(hostRow: HostRow, input: PublicPageInput, path: string): PublicPagePayload | undefined {
  if (!hostRow.recoverySources.length || hasRestoreQuery(input.search)) return undefined;
  const referer = refererHostname(input.referer);
  const source = hostRow.recoverySources.find(item => item.host === referer);
  if (!source) return undefined;
  const original = reverseDomainTemplate(source.redirectTo, path);
  if (!original) return undefined;
  const location = recoveryHref(source.host, original, input.search);
  if (location.length > 2048) return undefined;
  return {
    kind: "redirect",
    status: 302,
    location,
    siteId: hostRow.siteId,
    locale: unprefixedLocale(hostRow),
    cache: "no-store",
    translationComplete: true,
  };
}

function presentDomainRecovery(payload: PublicPagePayload, hostRow: HostRow, input: PublicPageInput): PublicPagePayload {
  if (hostRow.recoveryEnabled && hasRestoreQuery(input.search)) {
    return { ...payload, cache: "no-store", clearSiteCache: true as const };
  }
  if (payload.cache !== "public") return payload;
  if (!hostRow.recoverySources.length && !hostRow.pendingRecoveryTemplates.some(template => reverseDomainTemplate(template, input.path) !== undefined)) return payload;
  if (input.referer) return { ...payload, cache: "no-store" };
  return { ...payload, varyReferer: true as const };
}

function hasRestoreQuery(search: string | undefined) {
  return recoverySearchParams(search).getAll(recoveryQuery).includes("1");
}

function recoverySearchParams(search: string | undefined) {
  const value = search?.startsWith("?") ? search.slice(1) : search ?? "";
  return new URLSearchParams(value);
}

function refererHostname(referer: string | undefined) {
  if (!referer || hasHeaderBreak(referer)) return undefined;
  try {
    const url = new URL(referer);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return normalizeDomainHost(url.hostname);
  } catch {
    return undefined;
  }
}

function recoveryHref(host: string, path: string, search: string | undefined) {
  const kept = domainQuery(search, true);
  const url = new URL("https://" + host);
  url.pathname = path;
  return `${url.href}?${kept ? `${kept}&` : ""}${recoveryQuery}=1`;
}

function redirectCache(cacheMode: PublicPageCache, search: string | undefined): PublicPageCache {
  const query = search?.startsWith("?") ? search.slice(1) : search;
  return query ? "no-store" : cacheMode;
}

function normalizePath(value: string) {
  const path = value.trim();
  if (!path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#") || hasHeaderBreak(path) || !isSameSitePath(path)) {
    throw new CmsValidationError("Invalid path");
  }
  return path;
}

function requestOrigin(value: string | undefined, host: string) {
  const fallback = `https://${host}`;
  if (!value) return fallback;
  try {
    const url = new URL(value);
    const named = url.hostname.toLowerCase().replace(/\.$/, "");
    if (!["http:", "https:"].includes(url.protocol) || named !== host) return fallback;
    return url.origin;
  } catch {
    return fallback;
  }
}

function withSearch(path: string, search: string | undefined) {
  if (!search) return path;
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (!query) return path;
  if (hasHeaderBreak(path) || hasHeaderBreak(query)) throw new CmsValidationError("Invalid path");
  return `${path}${path.includes("?") ? "&" : "?"}${query}`;
}

async function readMerchant(
  database: Database,
  cache: Cache | undefined,
  translationSource: PublicPageTranslation | undefined,
  host: HostRow,
  origin: string,
  locale: string,
  moduleKey: string,
  cacheMode: PublicPageCache,
  acceptedPreview = false,
  errorContext?: ErrorTemplateContext,
  publicStorageBase?: string,
): Promise<PublicPagePayload> {
  const language = locale.trim().toLowerCase();
  const baseKey = merchantFeedCacheKey(host.siteId, language, moduleKey, origin);
  const [generation, documentGeneration] = await cache?.getMany([translationLocaleGenerationKey(language), documentGenerationKey]) ?? [];
  const key = generation || documentGeneration ? `${baseKey}:${generation ?? ""}:${documentGeneration ?? ""}` : baseKey;
  const document = await readExpiring(cache, key, async () => readMerchantFeed({
    database,
    cache,
    translation: await openPublicTranslation(translationSource, host, language),
    host: merchantFeedHost(host),
    origin,
    locale: language,
    moduleKey,
    ...(publicStorageBase ? { publicStorageBase } : {}),
  }).then((value) => value ?? null));
  if (!document) return errorPayload(database, cache, 404, "merchant-module", cacheMode, host, locale, false, acceptedPreview, errorContext);
  return { kind: "merchant", status: 200, document, siteId: host.siteId, locale, cache: cacheMode, translationComplete: true };
}

function sitemapPartPath(key: string, part: number) {
  return part ? `/sitemap-${key}-${part + 1}.xml` : `/sitemap-${key}.xml`;
}

function sitemapFileName(path: string) {
  return /^\/sitemap-([a-z0-9.-]+)\.xml$/.exec(path)?.[1];
}
