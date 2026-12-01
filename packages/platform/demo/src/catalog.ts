import manifest from "@platform/theme/active-manifest.ts";
import { themeCatalog, themeSectionIssues, themeTemplateIssues } from "@platform/theme/catalog.ts";
import { messageDefaults, type SlotDefinition } from "@platform/theme/define.ts";
import { useLayoutSlots } from "@platform/theme/layout-slots.ts";
import { registerThemeManifest, themeTemplateDirectory } from "@platform/theme/manifest-registry.ts";
import type { PagePayload, PublicDocument, PublicRefs } from "@platform/theme/payload.ts";
import { adoptQueryRefs, asRecord, publicStoredReferenceKind, readString } from "@platform/theme/refs.ts";
import { hasSectionView } from "@platform/theme/section-loader.ts";
import { sectionPreviewSetting } from "@platform/theme/section-preview.ts";
import { slotInstances } from "@platform/theme/slots.ts";
import { hasTemplateView } from "@platform/theme/template-loader.ts";
import { useSection } from "@platform/theme/use.ts";
import { mediaFile } from "./media.ts";
import { loadMockFiles } from "./mock-files.ts";
import { mockDocument, mockPage, mockRoute, mockSection, mockTemplate, themeMockTarget, withMockLocale } from "./mock/index.ts";
import type { MockPageDefinition, MockSectionCase, MockSiteDefinition } from "./mock/index.ts";
import type { MockSection } from "./mock/payload.ts";
import { resolveMockSectionIds } from "./mock/section-ids.ts";

registerThemeManifest(manifest);

const siteModules = import.meta.glob("@demo-mocks/site.ts", { import: "default" });
const pageModules = import.meta.glob("@demo-mocks/pages/**/*.ts", { import: "default" });
const [siteFiles, pageFiles] = await Promise.all([
  loadMockFiles(siteModules, isMockSite, "defineMockSite"),
  loadMockFiles(pageModules, isMockPageExport, "defineMockPage"),
]);

export const demoSite = siteFiles[0]?.value ?? { locale: "en" };
export const demoSiteIssue = siteFiles[0]?.issue;
export const demoPages = pageFiles.flatMap(({ file, value }) => value
  ? (Array.isArray(value) ? value : [value]).map(page => ({ file, page }))
  : []);
export const demoPageIssues = pageFiles.flatMap(({ issue }) => issue ? [issue] : []);
export const demoTheme = manifest.package.name;
export const demoSections = themeCatalog.sections;
export const demoTemplateIssues = new Map(themeTemplateIssues.map(issue => [issue.key, `${issue.file}: ${issue.message}`]));
export const demoSectionIssues = new Map(themeSectionIssues.map(issue => [issue.key, `${issue.file}: ${issue.message}`]));

const modules = (manifest.modules ?? []).map(module =>
  ({
    id: module.key,
    key: module.key,
    name: module.name,
    routePrefix: module.routePrefix ?? "",
    parentKey: module.parentKey ?? null,
    listCreatedAt: module.listCreatedAt,
    categoryLists: module.categoryLists,
    ...demoSite.modules?.find(override => override.key === module.key),
  }));

type PageSource = (typeof demoPages)[number];

const sectionDefinitions = new Map(demoSections.map(section => [section.key, section]));
const localePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const localeCodes = [demoSite.locale, ...demoSite.locales ?? []];
const prefixes = localeCodes.filter(locale => locale !== demoSite.locale);
const routePattern = /^\/(?:[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*)?$/;
const reserved = new Set(["/assets", "/_astro", "/_demo", "/_preview_"]);

export function pageAt(path: string) {
  if (!path) return undefined;
  const key = path.replace(/\/+$/, "") || "/";
  return demoPages.find(source => source.page.path === key);
}

export function exportedPages() {
  const issues = demoSiteIssue ? [demoSiteIssue, ...demoPageIssues] : demoPageIssues;
  if (issues.length) throw new Error(issues.join("\n"));
  const selected = demoPages.filter(({ page }) => page.export === true);
  if (!selected.length) throw new Error("Set export: true on at least one page in mocks/pages/.");
  return selected.map(source => {
    const { issues, assets } = inspectPage(source, new URL("http://localhost"));
    if (issues.length) throw new Error(issues.join("\n"));
    return { ...source, assets };
  });
}

export function defaultSection(key: string, options?: MockSectionCase) {
  const section = sectionDefinitions.get(key);
  return mockSection(key, { ...sectionPreviewSetting(section?.settings ?? []), ...options?.setting }, {
    settingBinds: options?.settingBinds,
    messages: { ...messageDefaults(section?.messages), ...options?.messages },
  });
}

export function inspectPage({ page, file }: PageSource, url: URL) {
  const issues = demoSiteIssue ? [demoSiteIssue] : [];
  const target = themeMockTarget(page.path + url.search, prefixes);
  const locale = page.locale ?? (target?.locale || demoSite.locale);
  if (!routePattern.test(page.path) || reserved.has("/" + page.path.split("/")[1])) issues.push(`Invalid page path "${page.path}".`);
  if (demoPages.filter(candidate => candidate.page.path === page.path).length > 1) issues.push(`Duplicate page path "${page.path}".`);
  if (!localeCodes.every(code => localePattern.test(code)) || !localeCodes.includes(locale) || (target?.locale && target.locale !== locale)) {
    issues.push(`Invalid or undeclared locale "${locale}".`);
  }

  const instance = manifest.templates?.find(template => template.instanceKey === page.templateKey);
  const key = themeTemplateDirectory(page.templateKey, themeCatalog.templates.map(template => template.key));
  const schema = themeCatalog.templates.find(template => template.key === key);
  if (!instance) issues.push(`Unknown template instance "${page.templateKey}".`);
  else if (!schema) issues.push(demoTemplateIssues.get(key) ?? `Template "${key}" is missing setting.ts.`);
  else if (!hasTemplateView(key)) issues.push(`Template "${key}" is missing render.astro.`);
  const module = modules.find(item => item.key === page.moduleKey);
  if (!module) issues.push(`Unknown module "${page.moduleKey}".`);

  const refs = combineRefs(demoSite.refs, page.refs);
  const layout = demoSite.layout ?? mockDocument();
  const template = demoSite.templates?.[page.templateKey] ?? mockTemplate(key, { instanceKey: page.templateKey });
  const ids = new Set<string>();
  const layoutSlots = themeCatalog.layout.slots;
  const templateSlots = schema?.slots ?? [];
  const documentSlots = resolveMockSectionIds({
    layout: useLayoutSlots(page.templateKey) ? layout.slots : {},
    template: template.slots,
    page: page.slots,
  });
  const layoutBody = validateSlots(documentSlots.layout, layoutSlots, "layout", issues, ids);
  const templateBody = validateSlots(documentSlots.template, templateSlots, "template", issues, ids);
  const pageBody = validateSlots(documentSlots.page, templateSlots.filter(slot => slot.scope === "page"), "page", issues, ids);
  const route = mockRoute(target?.contentPath ?? page.path, { baseUrl: url.origin, locale, prefixed: target?.localePrefixed });
  const payload = mockPage({
    locale,
    route,
    templateKey: page.templateKey,
    moduleKey: page.moduleKey,
    module,
    modules,
    site: { ...demoSite.site, defaultLocale: demoSite.locale, supportedLocales: localeCodes },
    layout: { ...layout, slots: layoutBody },
    template: { ...template, slots: templateBody },
    page: { templateKey: page.templateKey, slots: pageBody, hiddens: page.hiddens },
    entry: page.entry,
    parentEntry: page.parentEntry,
    parentModule: page.parentModule,
    childList: page.childList,
    refs,
    seo: { ...asRecord(page.seo), robots: ["noindex", "nofollow"] },
  });
  const visible = (target ? withMockLocale(payload, target, url.origin) : payload) as PagePayload;
  const slots = renderedSlots(visible);
  for (const { name, scope, sections } of slots) {
    for (const section of sections) {
      if (sectionDefinitions.has(section.key) && !hasSectionView(section.key)) {
        issues.push(`${scope}.${name}.${section.id}: Section "${section.key}" is missing render.astro.`);
      }
    }
  }
  const references = checkReferences({
    site: visible.site.fields, entry: visible.entry.fields, parentEntry: visible.parentEntry?.fields,
    layout: { setting: visible.theme.setting, messages: visible.theme.messages },
    template: { setting: visible.template.setting, messages: visible.template.messages },
    slots: Object.fromEntries(slots.map(({ name, sections }) => [name, sections])),
    assets: page.assets,
  }, refs, "payload");
  issues.push(...references.issues);
  return { payload: visible, assets: references.assets, issues: issues.map(issue => `${file} (${page.path}): ${issue}`) };
}

export function inspectSlots(payload: PagePayload) {
  return renderedSlots(payload).map(({ name, scope, sections }) => ({
    name, scope,
    sections: sections.map(instance => ({
      id: instance.id, key: instance.key, settings: useSection({ payload, section: instance }).setting,
    })),
  }));
}

function renderedSlots(payload: PagePayload) {
  const templateKey = themeTemplateDirectory(payload.page.templateKey, themeCatalog.templates.map(template => template.key));
  const templateSlots = themeCatalog.templates.find(template => template.key === templateKey)?.slots ?? [];
  const layoutSlots = useLayoutSlots(payload) ? themeCatalog.layout.slots : [];
  return [...layoutSlots, ...templateSlots].map(slot => {
    const name = slot.key;
    const scope = slot.scope === "layout" ? "layout" : slot.scope === "page" && Object.hasOwn(payload.page.slots ?? {}, name) ? "page" : "template";
    const document = scope === "layout" ? payload.theme : scope === "page" ? payload.page : payload.template;
    return { name, scope, sections: slotInstances(document, name, []) };
  });
}

function isMockSite(value: unknown): value is MockSiteDefinition {
  const site = asRecord(value);
  if (!site || typeof site.locale !== "string") return false;
  if (site.locales !== undefined && (!Array.isArray(site.locales) || !site.locales.every(locale => typeof locale === "string"))) return false;
  if (site.modules !== undefined) {
    if (!Array.isArray(site.modules)) return false;
    const manifestKeys = new Set<string>((manifest.modules ?? []).map(module => module.key));
    const overriddenKeys = new Set<string>();
    for (const module of site.modules) {
      const key = asRecord(module)?.key;
      if (typeof key !== "string") return false;
      if (!manifestKeys.has(key)) throw new Error(`Module override "${key}" does not match a module key in the theme manifest.`);
      if (overriddenKeys.has(key)) throw new Error(`Duplicate module override for "${key}".`);
      overriddenKeys.add(key);
    }
  }
  if (site.layout !== undefined && !asRecord(asRecord(site.layout)?.slots)) return false;
  if (site.templates !== undefined) {
    const templates = asRecord(site.templates);
    if (!templates || !Object.values(templates).every(template => asRecord(asRecord(template)?.slots))) return false;
  }
  return site.queryEntries === undefined || typeof site.queryEntries === "function";
}

function isMockPageExport(value: unknown): value is MockPageDefinition | MockPageDefinition[] {
  return Array.isArray(value) ? value.every(isMockPage) : isMockPage(value);
}

function isMockPage(value: unknown): value is MockPageDefinition {
  const page = asRecord(value);
  return Boolean(page && typeof page.path === "string" && typeof page.templateKey === "string"
    && typeof page.moduleKey === "string" && asRecord(page.slots));
}

function validateSlots(
  slots: PublicDocument["slots"], definitions: readonly SlotDefinition[], scope: string,
  issues: string[], ids: Set<string>,
) {
  return Object.fromEntries(Object.entries(slots).map(([name, sections]) => {
    const slot = definitions.find(definition => definition.key === name);
    if (!slot) issues.push(`${scope}.${name}: Unknown slot.`);
    if (!Array.isArray(sections)) {
      issues.push(`${scope}.${name}: Expected an array of sections.`);
      return [name, []];
    }
    if (slot?.max !== undefined && sections.length > slot.max) issues.push(`${scope}.${name}: Maximum ${slot.max} sections.`);
    const normalized = sections.flatMap((value, index) => {
      if (typeof asRecord(value)?.key !== "string") {
        issues.push(`${scope}.${name}.${index}: Expected a section with a key.`);
        return [];
      }
      const section = value as MockSection;
      const definition = sectionDefinitions.get(section.key);
      const location = `${scope}.${name}.${section.id ?? index}`;
      if (!definition) issues.push(`${location}: ${demoSectionIssues.get(section.key) ?? `Unknown section "${section.key}".`}`);
      else if (slot && !definition.groups.some(group => slot.groups.includes(group))) {
        issues.push(`${location}: Section "${section.key}" is unavailable in this slot.`);
      }
      if (!section.id || !/^[a-z]{3}$/.test(section.id)) issues.push(`${location}: Use a three-letter lowercase section ID.`);
      else if (ids.has(section.id)) issues.push(`${location}: Duplicate section ID "${section.id}".`);
      if (section.id) ids.add(section.id);
      const defaults = defaultSection(section.key);
      return [{
        ...section, setting: { ...defaults.setting, ...section.setting },
        messages: { ...defaults.messages, ...section.messages },
      }];
    });
    return [name, normalized];
  }));
}

export function combineRefs(shared: PublicRefs | undefined, local: PublicRefs | undefined) {
  const target = mockPage({ refs: {} });
  adoptQueryRefs(target, local);
  adoptQueryRefs(target, shared);
  return target.refs;
}

export function checkReferences(value: unknown, refs: PublicRefs, location: string) {
  const issues: string[] = [];
  const assets = new Set<string>();
  const visitedRefs = new Set<unknown>();
  function visit(node: unknown, path: string) {
    if (typeof node === "string" && node.trim().startsWith("/assets/")) {
      const filePath = node.trim().split(/[?#]/, 1)[0]!;
      const media = mediaFile(filePath);
      if (media) assets.add(media.name);
      else issues.push(`${path}: Missing demo asset "${node}".`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        const section = asRecord(item);
        const identifier = typeof section?.key === "string" && typeof section.id === "string" ? section.id : index;
        visit(item, `${path}[${identifier}]`);
      });
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    const reference = readString(record.reference);
    const id = readString(record.id);
    const kind = publicStoredReferenceKind(reference);
    if (id && kind !== "other") {
      const group = kind === "survey" ? refs.survey : refs[kind]?.[reference.slice(kind.length + 1)];
      const resolved = group?.find(item => asRecord(item)?.id === id);
      if (!resolved) issues.push(`${path}: Missing reference "${reference}:${id}".`);
      else if (!visitedRefs.has(resolved)) {
        visitedRefs.add(resolved);
        visit(resolved, `${path} (${reference}:${id})`);
      }
    }
    for (const [key, child] of Object.entries(record)) visit(child, `${path}.${key}`);
  }
  visit(value, location);
  return { issues, assets };
}
