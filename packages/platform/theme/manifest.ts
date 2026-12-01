import { isPointArea, pointListLimitsValid, validatePointDefaults } from "./point.ts";
import { errorTemplateKey } from "./error-template.ts";
import { themeViewportCategory, themeViewportCategoryAtWidth, themeViewportStrategyFact, type ThemeViewportCategory, type ThemeViewportStrategy } from "./viewport.ts";

export const propertyKeyPattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export const moduleKeyPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const moduleKinds = {
  page: { fixedVisibility: "public", requiresRoutePrefix: true, requiresTemplate: true, rejectsPageFields: false },
  model: { fixedVisibility: undefined, requiresRoutePrefix: false, requiresTemplate: false, rejectsPageFields: true },
} as const;

function moduleKind(kind: string) {
  return Object.hasOwn(moduleKinds, kind) ? moduleKinds[kind as keyof typeof moduleKinds] : undefined;
}

type ManifestValue = Readonly<{
  type: string;
  locale?: boolean;
  reference?: string;
  options?: readonly Readonly<{ label: string; value: string | number }>[];
  fields?: readonly ManifestProperty[];
  items?: ManifestValue;
  columns?: readonly string[];
  columnForm?: string;
  minItems?: number;
  maxItems?: number;
  maxDepth?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  area?: string;
  presentation?: Readonly<{ control?: string; sortable?: boolean; stableId?: boolean }>;
}>;

export type ManifestProperty = ManifestValue & Readonly<{
  key: string;
  label: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  searchable?: boolean;
  summary?: string;
  visibility?: string;
}>;


export type ManifestCategoryList = Readonly<{
  key: string;
  field: string;
  includePrimaryParent?: boolean;
  includeDescendants?: boolean;
}>;

export type ManifestModule = Readonly<{
  key: string;
  name: string;
  kind?: string;
  visibility?: string;
  sitemap?: boolean;
  parentKey?: string | null;
  view?: "table" | "tree";
  listCreatedAt?: "asc" | "desc";
  categoryLists?: readonly ManifestCategoryList[];
  routePrefix?: string;
  templateKey?: string;
  moduleProperties?: readonly ManifestProperty[];
  entryProperties?: readonly ManifestProperty[];
}>;

export type ManifestTemplate = Readonly<{
  key: string;
  instanceKey: string;
  label: string;
  layout?: boolean;
}>;

export type ThemeViewportPreview = Readonly<{
  key: string;
  category?: ThemeViewportCategory;
  label: string;
  width: number;
  height: number;
}>;

export type ThemeViewport = Readonly<{
  strategy?: ThemeViewportStrategy;
  minWidth?: number;
  maxWidth?: number;
  supported?: Readonly<{ minWidth?: number; maxWidth?: number }>;
  width?: number;
  height?: number;
  variants?: readonly Readonly<{ key: string; label?: string; when: Readonly<{ minWidth?: number; maxWidth?: number }> }>[];
  previews?: readonly ThemeViewportPreview[];
}>;

export type SiteManifestInstall = Readonly<{
  locale: string;
  currency: string;
  host: string;
  account: string;
  name: string;
  password: string;
  email?: string;
}>;

export type SiteManifestPackage = Readonly<{
  key: string;
  name: string;
  version: string;
  description?: string;
  install?: SiteManifestInstall;
}>;

export type SiteManifest = Readonly<{
  package: SiteManifestPackage;
  viewport?: ThemeViewport;
  site: Readonly<{ properties?: readonly ManifestProperty[] }>;
  templates?: readonly ManifestTemplate[];
  modules?: readonly ManifestModule[];
}>;

const installLocalePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const installCurrencyPattern = /^[a-z]{3}$/;
const installHostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function defineSiteManifestPackage<T extends SiteManifestPackage>(definition: T): T {
  if (!moduleKeyPattern.test(definition.key)) throw new Error(`Invalid package key: ${definition.key}`);
  if (!definition.name.trim() || !definition.version.trim()) throw new Error("Site manifest package requires a name and version");
  if (definition.install) assertPackageInstall(definition.install);
  return definition;
}

function assertPackageInstall(install: SiteManifestInstall) {
  if (!installLocalePattern.test(install.locale.trim().toLowerCase())) throw new Error("Invalid package install locale");
  if (!installCurrencyPattern.test(install.currency.trim().toLowerCase())) throw new Error("Invalid package install currency");
  if (!installHostPattern.test(install.host.trim())) throw new Error("Invalid package install host");
  const account = install.account.trim();
  if (!account || account.length > 64) throw new Error("Invalid package install account");
  const name = install.name.trim();
  if (!name || name.length > 128) throw new Error("Invalid package install name");
  if (install.password.length < 8 || install.password.length > 256 || !/[A-Za-z]/.test(install.password) || !/\d/.test(install.password)) {
    throw new Error("Invalid package install password");
  }
  if (install.email !== undefined && install.email.trim().length > 320) throw new Error("Invalid package install email");
}

export function defineSiteManifestProperties<T extends readonly ManifestProperty[]>(definitions: T): T {
  validateProperties(definitions, "properties");
  return definitions;
}


export function defineSiteManifestTemplate<const T extends ManifestTemplate>(definition: T): T & ManifestTemplate {
  return definition;
}

export function findTemplateSeed<T extends Pick<ManifestTemplate, "instanceKey">>(
  instanceKey: string,
  seeds: readonly T[] | undefined,
): T | undefined {
  const exact = seeds?.find((seed) => seed.instanceKey === instanceKey);
  if (exact) return exact;
  const separator = instanceKey.lastIndexOf(".");
  if (separator < 0 || !/^[a-z0-9]{6}$/.test(instanceKey.slice(separator + 1))) return undefined;
  const baseKey = instanceKey.slice(0, separator);
  return seeds?.find((seed) => seed.instanceKey === baseKey && seed.instanceKey !== errorTemplateKey);
}

export function templateRendersLayoutSlots(instanceKey: string, seeds: readonly Pick<ManifestTemplate, "instanceKey" | "layout">[] | undefined, directoryLayout: boolean) {
  const seed = findTemplateSeed(instanceKey, seeds);
  return seed ? seed.layout !== false : directoryLayout;
}

export function defineSiteManifestModule<const T extends ManifestModule>(definition: T): T & ManifestModule & { kind: string; visibility: string } {
  if (definition.view !== undefined && definition.view !== "table" && definition.view !== "tree") throw new Error(`Invalid module view: ${definition.key}`);
  if (definition.listCreatedAt !== undefined && !["asc", "desc"].includes(definition.listCreatedAt)) throw new Error(`Invalid list order: ${definition.key}`);
  const listKeys = new Set<string>();
  const listFields = new Set<string>();
  for (const list of definition.categoryLists ?? []) {
    const field = definition.entryProperties?.find((property) => property.key === list.field);
    if (!propertyKeyPattern.test(list.key) || list.key.length > 64 || listKeys.has(list.key) || listFields.has(list.field)
      || field?.type !== "modules" || !field.reference || field.locale
      || (list.includePrimaryParent && field.reference !== definition.parentKey)) {
      throw new Error(`Invalid category list: ${definition.key}.${list.key}`);
    }
    listKeys.add(list.key);
    listFields.add(list.field);
  }
  const kind = definition.kind ?? "page";
  const kindFact = moduleKind(kind);
  if (!kindFact) throw new Error(`Invalid module kind: ${definition.key}`);
  const visibility = definition.visibility ?? "public";
  if (visibility !== "public" && visibility !== "private") throw new Error(`Invalid module visibility: ${definition.key}`);
  if (kindFact.fixedVisibility === "public" && visibility !== "public") throw new Error(`Page module visibility must be public: ${definition.key}`);
  return { ...definition, kind, visibility };
}

export const themeViewportPreviews = [
  { key: "large", label: "Large screen", width: 1920, height: 1080 },
  { key: "desktop", label: "Desktop", width: 1600, height: 900 },
  { key: "tablet", label: "Tablet", width: 768, height: 1024 },
  { key: "mobile", label: "Mobile", width: 375, height: 667 },
] as const satisfies readonly ThemeViewportPreview[];

export function defineSiteManifestViewport<T extends ThemeViewport>(viewport: T): T & { previews: readonly ThemeViewportPreview[] } {
  validateViewport(viewport);
  const floor = viewport.supported?.minWidth ?? viewport.minWidth ?? 375;
  const ceiling = viewport.supported?.maxWidth ?? viewport.maxWidth;
  const presets = themeViewportPreviews.filter((preview) => preview.width >= floor && (ceiling === undefined || preview.width <= ceiling));
  let previews = viewport.previews ?? presets;
  if (!viewport.previews && (viewport.strategy === "fixed" || presets.length === 0)) {
    const width = viewport.width ?? Math.min(Math.max(1600, floor), ceiling ?? Infinity);
    const category = themeViewportCategoryAtWidth(width);
    const preset = themeViewportPreviews.find((preview) => preview.key === category)!;
    previews = [{ ...preset, width, height: viewport.height ?? preset.height }];
  }
  const defined = { ...viewport, previews };
  validateViewport(defined);
  return defined;
}

export function defineSiteManifest<T extends SiteManifest>(definition: T): T & SiteManifest {
  defineSiteManifestPackage(definition.package);
  validateViewport(definition.viewport);
  const templates = validateTemplates(definition.templates);
  const instances = new Set((templates ?? []).map((template) => template.instanceKey));
  const modules = new Map<string, ManifestModule>();
  const normalized = (definition.modules ?? []).map((module) => {
    const next = defineSiteManifestModule(module);
    if (!moduleKeyPattern.test(next.key) || next.key.length > 128 || modules.has(next.key)) throw new Error(`Invalid or duplicate module key: ${next.key}`);
    if ((!next.parentKey || next.parentKey === next.key) && next.key.length > 64) throw new Error(`Module key exceeds the group key length: ${next.key}`);
    const name = next.name.trim();
    if (!name || name.length > 128) throw new Error(`Invalid module name: ${next.key}`);
    const kind = next.kind ?? "page";
    const kindFact = moduleKind(kind);
    if (!kindFact) throw new Error(`Invalid module kind: ${next.key}`);
    if (kindFact.requiresRoutePrefix && next.routePrefix === undefined) throw new Error(`Page module requires routePrefix: ${next.key}`);
    if (kindFact.requiresRoutePrefix && next.routePrefix !== undefined) assertThemeRoutePrefix(next.routePrefix, next.key);
    if (kindFact.rejectsPageFields && (next.routePrefix !== undefined || next.templateKey !== undefined || next.sitemap !== undefined)) {
      throw new Error(`Model module cannot declare page fields: ${next.key}`);
    }
    if (kindFact.requiresTemplate && !next.templateKey) throw new Error(`Page module requires a template instance: ${next.key}`);
    if (next.templateKey === errorTemplateKey) throw new Error(`The error template cannot be used by a page: ${next.key}`);
    if (next.templateKey !== undefined && !instances.has(next.templateKey)) throw new Error(`Unknown template instance: ${next.key}`);
    const named = { ...next, name };
    modules.set(next.key, named);
    return named;
  });
  validateProperties(definition.site.properties ?? [], "site", modules);
  for (const module of modules.values()) {
    validateProperties(module.moduleProperties ?? [], module.key, modules);
    validateProperties(module.entryProperties ?? [], module.key, modules);
    if (module.parentKey && !modules.has(module.parentKey)) throw new Error(`Unknown parent module: ${module.parentKey}`);
  }
  for (const module of modules.values()) {
    const seen = new Set<string>([module.key]);
    let parent = module.parentKey;
    while (parent) {
      if (modules.get(parent)?.parentKey === parent) break;
      if (seen.has(parent)) throw new Error(`Cyclic module parent: ${module.key}`);
      seen.add(parent);
      parent = modules.get(parent)?.parentKey;
    }
  }
  return {
    ...definition,
    ...(templates ? { templates } : {}),
    ...(definition.modules ? { modules: normalized } : {}),
  } as T;
}

function validateTemplates(templates: readonly ManifestTemplate[] | undefined) {
  if (!templates) return undefined;
  const instances = new Set<string>();
  const normalized = templates.map((template) => {
    if (!moduleKeyPattern.test(template.key) || template.key.length > 128) {
      throw new Error(`Invalid template key: ${template.key}`);
    }
    if (!moduleKeyPattern.test(template.instanceKey) || template.instanceKey.length > 128 || instances.has(template.instanceKey)) {
      throw new Error(`Invalid or duplicate template instance: ${template.instanceKey}`);
    }
    const label = template.label.trim();
    if (!label || label.length > 128) throw new Error(`Invalid template label: ${template.key}`);
    if ((template.key === errorTemplateKey) !== (template.instanceKey === errorTemplateKey)) {
      throw new Error(`The error template instance must use the error directory: ${template.key}`);
    }
    if (template.layout !== undefined && template.layout !== true && template.layout !== false) {
      throw new Error(`Invalid template layout: ${template.instanceKey}`);
    }
    instances.add(template.instanceKey);
    return { ...template, label };
  });
  return normalized;
}

function assertThemeRoutePrefix(prefix: string, key: string) {
  if (key === "page" && prefix) throw new Error("The page module route prefix stays empty.");
  if (prefix.length > 255) throw new Error(`Route prefix is too long: ${key}`);
  if (!prefix) return;
  const normalized = prefix.startsWith("/") ? prefix : `/${prefix}`;
  if (normalized === "/") return;
  const first = (normalized.split("/").filter(Boolean)[0] ?? "").toLowerCase();
  if (first.length < 3 || /^[a-z]{2}-[a-z]{2}$/.test(first)) throw new Error(`Invalid route prefix: ${key}`);
}

function validateProperties(definitions: readonly ManifestProperty[], label: string, modules?: ReadonlyMap<string, ManifestModule>) {
  const keys = new Set<string>();
  for (const definition of definitions) {
    if (!propertyKeyPattern.test(definition.key) || definition.key.length > 128 || keys.has(definition.key)) throw new Error(`Invalid or duplicate property key: ${label}.${definition.key}`);
    const type = definition.type.trim();
    if (!definition.label.trim() || definition.label.trim().length > 128 || !type || type !== definition.type) throw new Error(`Invalid property: ${label}.${definition.key}`);
    if (definition.description !== undefined && definition.description.trim().length > 500) throw new Error(`Property description is too long: ${label}.${definition.key}`);
    if (definition.visibility !== undefined && definition.visibility !== "public" && definition.visibility !== "private") {
      throw new Error(`Invalid property visibility: ${label}.${definition.key}`);
    }
    keys.add(definition.key);
    if (definition.searchable !== undefined && typeof definition.searchable !== "boolean") throw new Error(`Invalid property searchable flag: ${label}.${definition.key}`);
    let value: ManifestValue | undefined = definition;
    let path = `${label}.${definition.key}`;
    while (value) {
      if (!value.type?.trim() || value.type !== value.type.trim()) throw new Error(`Invalid property type: ${path}`);
      if (value.type === "point" || value.type === "points") {
        if (!isPointArea(value.area)) throw new Error(`Invalid point area: ${path}`);
        if (value.type === "points" && !pointListLimitsValid(value)) throw new Error(`Invalid points item limits: ${path}`);
      } else if (value.area !== undefined) {
        throw new Error(`Only point and points value types can declare an area: ${path}`);
      }
      if (modules && value.reference && !modules.has(value.reference)) throw new Error(`Unknown referenced module: ${path} -> ${value.reference}`);
      if (value.fields) validateProperties(value.fields, path, modules);
      value = value.items;
      path += ".items";
    }
    validatePointDefaults(definition, definition.default, `${label}.${definition.key}`);
  }
}

function validateViewport(viewport: ThemeViewport | undefined) {
  if (!viewport) return;
  const positive = (value: number | undefined) => value === undefined || (Number.isSafeInteger(value) && value > 0);
  const minWidth = viewport.supported?.minWidth ?? viewport.minWidth;
  const maxWidth = viewport.supported?.maxWidth ?? viewport.maxWidth;
  if (!positive(minWidth) || !positive(maxWidth) || !positive(viewport.width) || !positive(viewport.height)) {
    throw new Error("Viewport dimensions must be positive integers");
  }
  if ((minWidth ?? 375) < 375) throw new Error("Viewport minWidth cannot be less than 375");
  if (maxWidth !== undefined && (minWidth ?? 375) > maxWidth) throw new Error("Viewport minWidth exceeds maxWidth");
  const strategy = themeViewportStrategyFact(viewport.strategy ?? "responsive");
  if (strategy.requiresWidth && viewport.width === undefined) throw new Error("Fixed viewport requires width");
  if (!strategy.allowsWidth && viewport.width !== undefined) throw new Error("Only fixed viewport can declare width");
  if (viewport.width !== undefined && (viewport.width < (minWidth ?? 375) || (maxWidth !== undefined && viewport.width > maxWidth))) {
    throw new Error("Fixed viewport width is outside supported bounds");
  }
  if (!viewport.previews) return;
  if (viewport.previews.length === 0) throw new Error("Viewport previews are empty");
  const floor = Math.max(375, minWidth ?? 375);
  const keys = new Set<string>();
  for (const preview of viewport.previews) {
    if (!propertyKeyPattern.test(preview.key) || preview.key.length > 64 || keys.has(preview.key)) {
      throw new Error(`Invalid or duplicate viewport preview: ${preview.key}`);
    }
    keys.add(preview.key);
    if (preview.category !== undefined && !themeViewportCategory(preview.category)) {
      throw new Error(`Invalid viewport preview category: ${preview.key}`);
    }
    const label = preview.label.trim();
    if (!label || label.length > 128) throw new Error(`Invalid viewport preview label: ${preview.key}`);
    if (!positive(preview.width) || !positive(preview.height) || preview.width < floor || (maxWidth !== undefined && preview.width > maxWidth)) {
      throw new Error(`Viewport preview width is outside supported bounds: ${preview.key}`);
    }
  }
}
