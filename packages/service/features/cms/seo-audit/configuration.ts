import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { readSiteDomainsAndConsent, cmsConfigFrom, readManifestRecord, cmsInjectionConfigKey, merchantConfigKey } from "../site/document.ts";
import { normalizeInjection } from "../injection/service.ts";
import { readSiteSeo, seoContent } from "../seo/service.ts";
import { readPublicPageIdentity } from "../page/service.ts";
import { normalizeConsent } from "../consent/service.ts";
import { CmsSiteValidationError } from "../site/errors.ts";
import { activeEntryPageIds, readEntryRows } from "../entry/entity-lookup.ts";
import { formatModuleReference } from "../contract/resource-ref.ts";
import { cmsModuleKindHasPages } from "../contract/module-kind.ts";
import { parseMerchantTemplate } from "../merchant/template.ts";
import { CmsValidationError } from "../shared.ts";
import { loadIndexNowKey } from "../domain/indexnow.ts";
import { errorTemplateKey } from "../contract/error-template.ts";
import { checkCommentPolicy } from "../../comment/service.ts";
import { checkRedirects } from "./redirects.ts";
import { publicOrigin } from "./work.ts";

type Status = "healthy" | "issue" | "off";
type Check = { key: string; status: Status; items: string[]; moduleId?: string };

export async function siteConfiguration(db: Database): Promise<Check[]> {
  const config = cmsConfigFrom(db);
  const queries = orm(db);
  const [{site, domains, consent}, manifest, seo, home, modules] = await Promise.all([
    readSiteDomainsAndConsent(config), readManifestRecord(config), readSiteSeo(config), readPublicPageIdentity(db, "/"),
    queries
      .table("cms_modules")
      .select("id", "key", "status", "type")
      .orderBy("key")
      .getResult<{ id: string; key: string; status: string; type: string }>(),
  ]);
  const checks: Check[] = [];
  function check(key: string, valid: boolean | null, items: string[] = [], moduleId?: string) {
    checks.push({ key, status: valid === null ? "off" : valid ? "healthy" : "issue", items, moduleId });
  }
  const settings = site?.value;
  const hosts = domains.value.items.filter(domain => domain.canonicalPolicy === "independent" && publicOrigin(domain.host));
  check("site", settings?.status === "active");
  check("domains", hosts.length > 0, hosts.map(domain => domain.host));
  const redirects = await checkRedirects(db, hosts.map(domain => domain.host));
  check("redirects", redirects.enabled ? !redirects.issues.length : null, redirects.issues);
  const keyedDomains = hosts.filter(domain => domain.indexNowFileId);
  const invalidKeys: string[] = [];
  for (const domain of keyedDomains) {
    if (!await loadIndexNowKey(db, domain.id, domain.indexNowFileId!)) invalidKeys.push(domain.host);
  }
  check("indexnow", keyedDomains.length ? !invalidKeys.length : null, invalidKeys);
  const languages = settings?.supportedLocales ?? [];
  const missing = settings?.localeRouting === "host" ? languages.filter(locale =>
    !hosts.some(domain => (domain.defaultLocale ?? settings.defaultLocale) === locale)) : [];
  check("languages", !!settings && languages.includes(settings.defaultLocale) && !missing.length, missing);
  const theme = settings?.publishedThemeId && await queries
    .table("cms_themes")
    .select("name")
    .where("id", settings.publishedThemeId)
    .first<{ name: string }>();
  check("theme", Boolean(theme), theme ? [theme.name] : []);
  const missingTemplates = theme && settings?.publishedThemeId ? await queries
    .table("cms_pages")
    .as("p")
    .selectRaw('p.id as "pageId",p.module_id as "moduleId",p.template_key as template')
    .joinRaw("join cms_modules m on m.id=p.module_id and m.status='active'")
    .whereRaw(
      "p.status='active' and p.template_key!=? and p.template_key not in (\n      select t.key from cms_theme_templates t where t.theme_id=?\n      and case when json_valid(t.content_json) then json_type(t.content_json)='object' else false end\n    )",
      errorTemplateKey,
      settings.publishedThemeId,
    )
    .orderByRaw("p.template_key, p.id")
    .getResult<{ pageId: string; moduleId: string; template: string }>() : undefined;
  const candidates = missingTemplates?.results ?? [];
  const activePages = await activeEntryPageIds(db, candidates);
  const missingKeys = [...new Set(candidates.filter(page => activePages.has(page.pageId)).map(page => page.template))];
  check("templates", theme ? !missingKeys.length : null, missingKeys);
  check("home", Boolean(home), [], home?.moduleId);
  check("seo", Boolean(seo && validConfiguration(() => seoContent(seo.value.content))));

  const injections = settings?.injections.filter(item => item.status === "active") ?? [];
  const bodies = await config.getMany(injections.map(item => cmsInjectionConfigKey(item.id)));
  const invalidInjections = injections.filter((item, index) => {
    const body = bodies[index]?.value;
    return !body || typeof body !== "object" || Array.isArray(body) || !validConfiguration(() => normalizeInjection(body as Record<string, unknown>)) ||
      (item.domainId !== null && !domains.value.items.some(domain => domain.id === item.domainId));
  });
  check("injections", injections.length ? !invalidInjections.length : null);

  const appManifest = manifest?.value;
  const content = appManifest?.manifestJson;
  const named = content && typeof content === "object" && ["name", "short_name"].some(key => {
    const value = (content as Record<string, unknown>)[key];
    return typeof value === "string" && value.trim().length > 0;
  });
  check("manifest", appManifest?.status === "active" ? Boolean(named) : null);

  let policiesValid: boolean | null = null;
  if (consent?.value != null) {
    try {
      const policy = normalizeConsent(consent.value)!;
      const refs = policy.cookiePolicy ? [policy.consentPolicy, policy.cookiePolicy] : [policy.consentPolicy];
      const entries = await readEntryRows(db, refs.map(ref => ref.id));
      const pageIds = [...entries.values()].map(entry => entry.page_id).filter(id => typeof id === "string");
      const queries = orm(db);
      const pages = await queries
        .table("cms_pages")
        .selectRaw("id,module_id")
        .whereRaw(
          "status='active' and template_key!=? and id in (select value from json_each(?))",
          errorTemplateKey,
          JSON.stringify(pageIds),
        )
        .getResult<{ id: string; module_id: string }>();
      policiesValid = refs.every(ref => {
        const entry = entries.get(ref.id);
        const module = modules.results.find(module => module.id === entry?.module_id);
        return entry?.status === "active" && module?.status === "active" &&
          formatModuleReference(module.key) === ref.reference &&
          pages.results.some(page => page.id === entry.page_id && page.module_id === module.id);
      });
    } catch (error) {
      if (!(error instanceof CmsSiteValidationError)) throw error;
      policiesValid = false;
    }
  }
  check("consent", policiesValid);

  const templates = await config.getMany(modules.results.map(module => merchantConfigKey(module.id)));
  const invalid: string[] = [];
  let feeds = 0;
  modules.results.forEach((module, index) => {
    const template = templates[index];
    if (!template) return;
    feeds++;
    try {
      parseMerchantTemplate(template.value);
      if (module.status !== "active" || !cmsModuleKindHasPages(module.type)) invalid.push(module.key);
    } catch (error) {
      if (!(error instanceof CmsValidationError)) throw error;
      invalid.push(module.key);
    }
  });
  check("merchant", feeds ? invalid.length === 0 : null, invalid);
  const comments = await checkCommentPolicy(config, "cms.site");
  check("comments", comments === "disabled" ? null : comments === "enabled");
  return checks;
}

function validConfiguration(read: () => unknown) {
  try {
    read();
    return true;
  } catch (error) {
    if (error instanceof CmsValidationError) return false;
    throw error;
  }
}
