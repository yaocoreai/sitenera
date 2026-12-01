import { cmsModuleKindHasPages } from "@service/features/cms/contract/module-kind.ts";
import type { SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { AppContext } from "../../common/app/context.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../common/config/contracts.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { forgetConfigRecords } from "../../common/config/service.ts";
import { createAdminAccount, deleteAdminAccount, hasAdminAccount } from "../admin/service.ts";
import { discardChatSite } from "../chat/service.ts";
import {
  applyThemeInstall,
  assertCmsSiteCreation,
  createCmsInjectionService,
  createCmsManifestService,
  createCmsRedirectService,
  createCmsSeoService,
  createCmsSiteFileService,
  createCmsSiteService,
  createCmsThemeService,
  declareCurrentSiteTranslation,
  defaultRobotsTxt,
  defaultSiteSeoContent,
  discardCmsSite,
  ensureDefaultTemplates,
  ensureThemeHomePage,
  forgetCachePrefixes,
  finishSiteTranslationReset,
  issueEditorTicket,
  listCmsSiteHosts,
  refreshConsentCache,
  refreshInjectionsCache,
  refreshManifestCache,
  refreshOpenModulesCache,
  refreshPublicHostCache,
  refreshPublicPathCatalogs,
  refreshPublishedSeo,
  refreshThemeDocuments,
  syncPaginationSource,
  type ThemeInstallDefinition,
} from "../cms/service.ts";
import { unlinkAccount } from "../member/service.ts";
import { InstallAlreadyConfigured, InstallValidationError } from "./errors.ts";

async function forgetInstalledPublicCache(database: Database, cache: Cache, siteId: string, previousHosts: readonly string[] = []) {
  await refreshPublicHostCache(database, cache, siteId, previousHosts);
  await refreshPublishedSeo(database, cache);
  await refreshConsentCache(database, cache, siteId);
  await refreshInjectionsCache(database, cache, siteId);
  await refreshOpenModulesCache(database, cache);
  await refreshPublicPathCatalogs(database, cache);
  await refreshManifestCache(database, cache);
  await forgetCachePrefixes(cache, ["layout:", "template:"]);
  await refreshThemeDocuments(database, cache);
}

const installFlowKey = "install";

export type InstallStatus = Readonly<{
  installed: boolean;
  skipLogin: boolean;
  ops: boolean;
}>;

export type InstallInput = Readonly<{
  account: string;
  name: string;
  email?: string;
  password: string;
  siteName: string;
  defaultLocale: string;
  defaultCurrency: string;
  localeRouting?: SiteLocaleRouting;
  siteHost?: string;
  theme?: ThemeInstallDefinition;
}>;

export type InstallAccount = Readonly<{
  id: string;
  account: string;
  name: string;
  email: string | null;
  installed: true;
}>;

type InstallFlow = Readonly<{
  installed: true;
  accountId: string;
  completedAt: string;
}>;

export async function issueInstallSettingTicket(app: AppContext, webOrigin: string) {
  if (await hasAdminAccount(app)) throw new InstallAlreadyConfigured();
  return issueEditorTicket(await app.cache(), app.secrets.themeKey, { webOrigin, expiresInSeconds: 300 });
}

export async function readInstallStatus(app: AppContext): Promise<InstallStatus> {
  return {
    installed: await hasAdminAccount(app),
    skipLogin: app.configuration.adminSkipLogin === true,
    ops: app.configuration.ops === true,
  };
}

export async function createInstall(
  app: AppContext,
  input: InstallInput,
): Promise<InstallAccount> {
  if (await hasAdminAccount(app)) throw new InstallAlreadyConfigured();
  const homeModuleKey = input.theme ? installHomeModule(input.theme)?.key : undefined;
  if (input.theme && !homeModuleKey) throw new InstallValidationError("A page module with kind page and an empty route prefix is required");
  const database = await app.database();
  const siteInput = installSiteInput(input);
  assertCmsSiteCreation(siteInput);
  const created = await createAdminAccount(app, input);
  if (!created) throw new InstallAlreadyConfigured();
  try {
    const cache = await app.cache();
    const config = await app.config();
    const translation = await app.translation();
    await finishSiteTranslationReset(database, translation);
    const site = await createCmsSiteService(database).create(siteInput);
    let hosts: readonly string[] = [];
    try {
      hosts = await listCmsSiteHosts(database);
      await forgetConfigRecords(cache, "cms.site", "payment.currency");
      await declareCurrentSiteTranslation(database, translation);
      await ensureInstalledSiteRecords(database, site.id, config);
      await syncPaginationSource(database, translation);
      await createCmsThemeService(database, { config }).createInitial(site.id, site.remark ?? "");
      if (input.theme && homeModuleKey) {
        await applyThemeInstall(database, site.id, input.theme, { translation, cache });
        await ensureDefaultTemplates(database, site.id, input.theme.templates ?? []);
        await ensureThemeHomePage(database, site.id, homeModuleKey);
      }
      await forgetInstalledPublicCache(database, cache, site.id, hosts);
      await cache.put(installFlowKey, JSON.stringify({
        installed: true,
        accountId: created.id,
        completedAt: created.createdAt,
      } satisfies InstallFlow));
    } catch (error) {
      try {
        await rollbackInstallSite(database, site.id, translation);
      } finally {
        await forgetConfigRecords(cache, "cms.site", "payment.currency");
        await forgetInstalledPublicCache(database, cache, site.id, hosts);
      }
      throw error;
    }
  } catch (error) {
    await rollbackInstallAccount(app, created.id);
    throw error;
  }
  return {
    id: created.id,
    account: created.account,
    name: created.name,
    email: created.email,
    installed: true,
  };
}

export async function ensureInstalledSiteRecords(database: Database, siteId: string, config?: Config) {
  const sites = createCmsSiteService(database, undefined, config);
  const site = await sites.get(siteId);
  if (!site) throw new InstallValidationError("CMS site not found");
  if (!site.consent) await sites.ensureConsent(siteId, installConsent());
  const seo = createCmsSeoService(database, config);
  if (!(await seo.readSite())) {
    await seo.ensureSite(defaultSiteSeoContent() as JsonValue, defaultRobotsTxt);
  }
  const manifests = await createCmsManifestService(database, config).list(siteId, {});
  if (!manifests.some((item) => item.domainId == null)) {
    await createCmsManifestService(database, config).create(siteId, {
      manifestJson: installManifest(),
      status: "active",
    });
  }
  await ensureInstalledSiteFiles(database, siteId, site.remark ?? "");
  await ensureInstalledSiteInjection(database, siteId, site.remark ?? "", config);
  await ensureInstalledSiteRedirects(database, siteId);
}

async function ensureInstalledSiteFiles(database: Database, siteId: string, remark: string) {
  const files = createCmsSiteFileService(database);
  const existing = new Set(
    (await files.list(siteId)).filter((file) => file.domainId == null).map((file) => file.path),
  );
  if (!existing.has("/llms.txt")) {
    await files.create(siteId, {
      path: "/llms.txt",
      contentType: "text/plain; charset=utf-8",
      content: { type: "text", text: installLlmsText(remark) },
    });
  }
}

function installLlmsText(remark: string) {
  return `# ${installSiteTitle(remark)}\n`;
}

async function ensureInstalledSiteInjection(database: Database, siteId: string, remark: string, config?: Config) {
  const injections = createCmsInjectionService(database, config);
  if ((await injections.list(siteId)).some((item) => item.domainId == null)) return;
  await injections.create(siteId, {
    remark: installSiteTitle(remark),
    snippets: [{ placement: "head-end", code: "<script></script>" }],
    subscriptions: [],
    requiredConsent: [],
    status: "active",
  });
}

const installRedirects = [
  { fromPath: "/old", toPath: "/", statusCode: 302, remark: "Demo" },
] as const;

async function ensureInstalledSiteRedirects(database: Database, siteId: string) {
  const redirects = createCmsRedirectService(database);
  for (const redirect of installRedirects) {
    if (await hasSiteWideRedirect(redirects, siteId, redirect.fromPath)) continue;
    await redirects.create(siteId, redirect);
  }
}

async function hasSiteWideRedirect(
  redirects: ReturnType<typeof createCmsRedirectService>,
  siteId: string,
  fromPath: string,
) {
  let offset = 0;
  for (;;) {
    const listed = await redirects.list(siteId, { offset, limit: 100, fromPath });
    if (listed.items.some((item) => item.host == null)) return true;
    offset += listed.items.length;
    if (!listed.items.length || offset >= listed.total) return false;
  }
}

function installSiteTitle(remark: string) {
  return remark.replace(/\s+/g, " ").trim() || "Site";
}

function installConsent() {
  return {
    consentPolicy: { reference: "module.page", id: "consent" },
    cookiePolicy: { reference: "module.page", id: "cookies" },
    version: 1,
    maxAgeDays: 180,
  };
}

function installManifest() {
  return {
    name: "{{site.fields.title}}",
    short_name: "{{site.fields.title}}",
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: "#ffffff",
    background_color: "#ffffff",
    icons: [
      { src: "{{site.fields.seo_favicon | image_url}}", sizes: "150x150" },
      { src: "{{site.fields.seo_favicon | image_url}}", sizes: "any" },
      { src: "{{site.fields.seo_apple_touch_icon | image_url}}", sizes: "180x180" },
    ],
  };
}

export function installHomeModule(definition: ThemeInstallDefinition) {
  return (definition.modules ?? []).find((module) => cmsModuleKindHasPages(module.kind ?? "") && module.routePrefix === "");
}

function installSiteInput(input: InstallInput) {
  const host = input.siteHost?.trim();
  return {
    remark: input.siteName,
    defaultLocale: input.defaultLocale,
    supportedLocales: [input.defaultLocale],
    localeRouting: input.localeRouting ?? "path",
    defaultCurrency: input.defaultCurrency,
    ...(host ? { domains: [{ host, canonicalPolicy: "independent" as const }] } : {}),
  };
}

async function rollbackInstallAccount(app: AppContext, id: string) {
  await unlinkAccount(await app.database(), "admin", id);
  await deleteAdminAccount(app, id);
}

export async function rollbackInstallSite(database: Database, siteId: string, translation?: Translation) {
  await discardChatSite(database);
  await discardCmsSite(database, siteId, translation);
}
