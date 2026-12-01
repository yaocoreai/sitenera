import type { Cache, Database } from "@platform/capability/contracts.ts";
import { readEntryRecord } from "./page/record-cache.ts";

export { readCmsEntryCaptions, readCmsEntryLabels } from "./entry/labels.ts";
export { activeEntryPageIds, findEntityEntries } from "./entry/entity-lookup.ts";
export { createEntitySql, parseEntityLayout } from "./entry/entity-layout.ts";
export { readEntryLinkTarget } from "./entry/link-target.ts";

export async function cmsEntryExists(database: Database, cache: Cache | undefined, entryId: string) {
  return (await readEntryRecord(database, cache, entryId)) !== null;
}

export { assetProvider, assetResourceDriverAddress, readNavigableAssetHref } from "./asset/service.ts";
export { readPublicEntryEvidence, publicEntrySourceLocale } from "./entry/public-evidence.ts";
export { listPublicEntryModuleKeys } from "./entry/public-modules.ts";
export { createCmsEntryService } from "./entry/service.ts";
export { createCmsModuleService, refreshModuleCatalog } from "./module/service.ts";
export { createCmsSiteFileService } from "./file/service.ts";
export { createCmsInjectionService } from "./injection/service.ts";
export { createCmsManifestService } from "./manifest/service.ts";
export { createCmsRedirectService } from "./redirect/service.ts";
export {
  forgetCachePrefixes,
  forgetSitePageDocuments,
  invalidateTranslatedPageDocuments,
  createPublicPageService,
  joinRoutePath,
  publicHostCacheKey,
  readPublicPageIdentity,
  refreshConsentCache,
  refreshInjectionsCache,
  refreshManifestCache,
  refreshOpenModulesCache,
  refreshPublicHostCache,
  refreshPublicPathCatalogs,
  refreshPublishedSeo,
  refreshThemeDocuments,
} from "./page/service.ts";
export {
  assertCmsSiteCreation,
  assetStorageMountKey,
  CmsConflictError,
  CmsNotFoundError,
  CmsSiteConflictError,
  CmsSiteValidationError,
  CmsValidationError,
  cmsConfigFrom,
  cmsSiteOwnerId,
  createCmsSiteService,
  discardCmsSite,
  listCmsSiteHosts,
  readCommentAdminTarget,
  readCommentPublicTarget,
  readConsentRecord,
  readSiteRecord,
  resolveRequestSite,
  resolveSiteIcon,
  resolveSiteName,
  type CommentAdminTarget,
  type CommentPublicTarget,
} from "./site/service.ts";
export { declareCurrentSiteTranslation, finishSiteTranslationReset } from "./site/translation-sync.ts";
export {
  createCmsSeoService,
  defaultRobotsTxt,
  defaultSiteSeoContent,
  seoGenerateAgent,
  seoGenerateInstructions,
  syncPaginationSource,
} from "./seo/service.ts";
export { paginationSeoKey } from "./seo/pagination.ts";
export {
  applyThemeInstall,
  ensureThemeHomePage,
  themeInstallSchema,
  type ThemeInstallDefinition,
} from "./sync/service.ts";
export {
  createCmsThemeService,
  ensureDefaultTemplates,
  issueEditorTicket,
  readPreviewTicket,
  verifyEditorTicket,
  ThemeKeyMissingError,
} from "./theme/service.ts";
export { assetCacheKey, linkCacheKey } from "./page/ref-type.ts";
export { pageSnapshotArchivePrefix } from "./page/snapshot.ts";
export { refreshPayloadRecords } from "./page/record-cache.ts";
export { recoverPendingPageInvalidations } from "./page/snapshot-recovery.ts";
export { normalizeDomainHost } from "./domain-host.ts";
export { cmsSiteConfigKey, readDomainsRecord } from "./site/document.ts";
export { frameworkLogoSvg } from "./site/framework-logo.ts";
export { readCmsSiteLocales } from "./site/locales.ts";
export { consentVisit, consentVisitMode, type ConsentPlace } from "./consent/service.ts";
export { cmsAIToolKeys, cmsAITools, projectRichTranslation } from "./ai/index.ts";

export { invalidatePublicFiles } from "./page/published-files.ts";
