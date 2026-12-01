import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { entryDocumentGenerationKey } from "@platform/http/cache-control.ts";
import type { CmsSyncMode } from "@service/features/cms/contract/sync-mode.ts";
import type { CmsVisibility } from "@service/features/cms/contract/visibility.ts";
import type { AppContext } from "../../../common/app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { cmsPageRouteExists, createCmsEntryService, retargetEntryPageTemplates } from "../entry/service.ts";
import { createCmsModuleService } from "../module/service.ts";
import { createCmsSeoService } from "../seo/service.ts";
import { forgetCachePrefixes, forgetSitePageDocuments, refreshOpenModulesCache, refreshPublishedSeo, refreshThemeDocuments } from "../page/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsSiteService, cmsConfigFrom, readSiteRecord } from "../site/service.ts";
import { createCmsThemeService, errorTemplateKey, prepareTemplateRemoval } from "../theme/service.ts";
import { cmsValueBehavior } from "../value/behavior.ts";
import { validateValueTypeNode, type ValueTypeNode } from "../value/types.ts";
import { isCmsLocalizableValueType } from "../value/index.ts";
import { cmsSummaryRoleError, manifestPropertyTypes, moduleKeyPattern, propertyKeyPattern } from "@service/features/cms/contract/manifest-rules.ts";
import { type CmsSummaryRole } from "@service/features/cms/contract/summary-role.ts";
import { cmsModuleKindFixedVisibility, cmsModuleKindHasPages, cmsModuleKindRejectsPageFields, cmsModuleKindRequiresRoutePrefix, cmsModuleKindRequiresTemplate, cmsModuleKindUsesRoutePrefix, isCmsModuleKind, type CmsModuleKind } from "@service/features/cms/contract/module-kind.ts";
import { cmsResourceDeclaresReference } from "@service/features/cms/contract/resource-name.ts";
import { preflightThemeModules } from "./module-preflight.ts";
import { discardAbsentThemeModules, syncThemeStructure } from "./structure.ts";
import { commitSyncCleanup, finishSyncCleanup, type ThemeStructureResources } from "./cleanup.ts";
import { validateCategoryLists, type CategoryListDefinition } from "../entry/category-list.ts";

export type ThemeInstallValueSchema = Omit<ValueTypeNode, "fields" | "items"> & Readonly<{
  fields?: readonly ThemeInstallProperty[];
  items?: ThemeInstallValueSchema;
}>;
export type ThemeInstallProperty = ThemeInstallValueSchema & Readonly<{
  default?: unknown;
  key: string;
  label: string;
  description?: string;
  required?: boolean;
  searchable?: boolean;
  summary?: CmsSummaryRole;
  visibility?: CmsVisibility;
}>;

export type ThemeInstallModule = Readonly<{
  key: string;
  name: string;
  kind?: CmsModuleKind;
  visibility?: CmsVisibility;
  sitemap?: boolean;
  parentKey?: string | null;
  view?: "table" | "tree";
  listCreatedAt?: "asc" | "desc";
  categoryLists?: readonly CategoryListDefinition[];
  routePrefix?: string;
  templateKey?: string;
  moduleProperties?: readonly ThemeInstallProperty[];
  entryProperties?: readonly ThemeInstallProperty[];
}>;


export type ThemeInstallTemplate = Readonly<{
  key: string;
  instanceKey: string;
  label: string;
}>;

export type ThemeInstallDefinition = Readonly<{
  site?: Readonly<{ properties?: readonly ThemeInstallProperty[] }>;
  templates?: readonly ThemeInstallTemplate[];
  modules?: readonly ThemeInstallModule[];
}>;

export type ThemeInstallResult = Readonly<{
  modules: number;
  properties: number;
}>;

type StoredModule = Readonly<{
  id: string;
  key: string;
  name: string;
  type: CmsModuleKind;
  visibility: CmsVisibility;
  parentKey: string | null;
  routePrefix: string;
  defaultTemplateKey: string | null;
  revision: number;
}>;
export async function syncFixedModuleRecords(database: Database, definition: readonly ThemeInstallModule[]) {
  if (!await readSiteRecord(cmsConfigFrom(database))) return { updated: 0 };
  const service = createCmsModuleService(database);
  const rows = await listAll((offset) => service.list(undefined, { offset, limit: 100 }));
  const current = new Map(rows.map((row) => [row.key, row]));
  let updated = 0;
  for (const module of orderedModules(definition)) {
    const record = current.get(module.key);
    if (!record) throw new CmsValidationError(`CMS module is missing: ${module.key}`);
    const input = moduleInput(module);
    if (sameModule(record, input)) continue;
    const next = await service.update(record.id, { ...input, expectedRevision: record.revision, skipEmptyRoutePrefixCheck: true });
    current.set(module.key, next);
    updated += 1;
  }
  return { updated };
}

export async function applyThemeInstall(
  database: Database,
  siteId: string,
  definition: ThemeInstallDefinition,
  resources?: ThemeStructureResources,
  mode: CmsSyncMode = "replace",
): Promise<ThemeInstallResult> {
  assertInstallableTheme(definition);
  const defined = orderedModules(definition.modules ?? []);
  await preflightThemeModules(database, defined, mode);
  await syncThemeStructure(database, definition, defined, moduleInput, mode, resources);
  const properties = (definition.site?.properties?.length ?? 0) + defined.reduce((sum, module) => sum + (module.moduleProperties?.length ?? 0) + (module.entryProperties?.length ?? 0), 0);
  if (mode === "add") return { modules: defined.length, properties };
  await syncFixedModuleRecords(database, defined);
  const moduleRecords = new Map((await createCmsModuleService(database).list(siteId, {})).items.map((module) => [module.key, module]));
  for (const module of definition.modules ?? []) {
    const current = moduleRecords.get(module.key);
    if (!current) throw new CmsValidationError(`CMS module is missing: ${module.key}`);
    const input = moduleInput(module);
    if (cmsModuleKindHasPages(current.type)) await createCmsSeoService(database).writeModuleFlag(current.id, input.includeInSitemap !== false);
    else await createCmsSeoService(database).deleteModule(current.id);
  }
  return { modules: defined.length, properties };
}

export async function pruneThemeInstall(database: Database, siteId: string, definition: ThemeInstallDefinition, resources?: ThemeStructureResources) {
  const defined = new Set((definition.modules ?? []).map(module => module.key));
  const existing = (await createCmsModuleService(database).list(siteId, {})).items;
  await finishSyncCleanup(database, resources);
  await discardAbsentThemeModules(database, existing.filter((module) => !defined.has(module.key)).map((module) => ({
    id: module.id,
    key: module.key,
    parentKey: module.parentKey,
  })), resources);
}

export async function syncInstalledThemeTemplates(
  database: Database,
  siteId: string,
  definition: ThemeInstallDefinition,
  mode: CmsSyncMode,
  resources?: ThemeStructureResources,
) {
  const seeds = definition.templates ?? [];
  const definedKeys = new Set(seeds.map((template) => template.instanceKey));
  definedKeys.add(errorTemplateKey);
  const themes = createCmsThemeService(database);
  const processed = new Set<string>();
  const modules = mode === "replace" ? (await createCmsModuleService(database).list(siteId, {})).items : [];
  for (;;) {
    const pending = (await themes.list(siteId)).items.filter((theme) => !processed.has(theme.id));
    if (!pending.length) return;
    const obsolete: { id: string; themeId: string; key: string; revision: number }[] = [];
    for (const theme of pending) {
      const templates = await listAll((offset) => themes.listTemplates(theme.id, offset, 100, false));
      const installed = new Set(templates.map((template) => template.key));
      for (const seed of seeds) {
        if (!installed.has(seed.instanceKey)) {
          await themes.ensureInstance({ themeId: theme.id, instanceKey: seed.instanceKey, name: seed.label });
        }
      }
      if (mode === "replace") {
        obsolete.push(...templates.filter((template) => !definedKeys.has(template.key)));
      }
      processed.add(theme.id);
    }
    if (!obsolete.length) continue;
    const extraKeys = [...new Set(obsolete.map((template) => template.key))];
    for (const module of modules) {
      const fallback = module.defaultTemplateKey;
      if (!cmsModuleKindHasPages(module.type) || !fallback || !definedKeys.has(fallback)) continue;
      await retargetEntryPageTemplates(database, module.id, extraKeys, fallback);
    }
    for (const template of obsolete) {
      const removal = await prepareTemplateRemoval(database, template.id, template.revision, "replace");
      await commitSyncCleanup(database, { kind: "template", themeId: template.themeId, templateId: template.id }, removal.statements, resources);
      await finishSyncCleanup(database, resources);
    }
  }
}

export type CmsSyncInput = Readonly<{
  siteId?: string;
  mode?: CmsSyncMode;
  theme: ThemeInstallDefinition;
}>;

export async function syncCmsTheme(
  app: AppContext,
  input: CmsSyncInput,
): Promise<Readonly<{ siteId: string } & ThemeInstallResult>> {
  const database = await app.database();
  const site = await createCmsSiteService(database).get(input.siteId);
  if (!site) throw new CmsNotFoundError("CMS site not found");
  const mode = input.mode === "replace" ? "replace" : "add";
  await assertThemeKeepsHomeModule(database, site.id, input.theme, mode);
  const translation = typeof app.translation === "function" ? await app.translation() : undefined;
  const cache = await app.cache();
  const resources = { translation, cache };
  const applied = await applyThemeInstall(database, site.id, input.theme, resources, mode);
  if (mode === "replace") await pruneThemeInstall(database, site.id, input.theme, resources);
  await syncInstalledThemeTemplates(database, site.id, input.theme, mode, resources);
  await ensureThemeHomePage(database, site.id);
  await refreshOpenModulesCache(database, cache);
  await refreshPublishedSeo(database, cache, { renderedDocuments: false });
  if (mode === "replace") {
    await forgetCachePrefixes(cache, ["template:", "page:", "entry:", "entry-page:"]);
    await refreshThemeDocuments(database, cache);
  }
  await forgetCachePrefixes(cache, ["link:", "asset:"]);
  await cache.put(entryDocumentGenerationKey, crypto.randomUUID());
  await forgetSitePageDocuments(database, cache);
  return { siteId: site.id, ...applied };
}

export async function ensureThemeHomePage(database: Database, siteId: string, homeModuleKey?: string) {
  const modules = (await createCmsModuleService(database).list(siteId, {})).items;
  if (homeModuleKey) {
    const module = modules.find((item) => item.key === homeModuleKey && cmsModuleKindHasPages(item.type) && item.routePrefix === "" && item.defaultTemplateKey);
    if (!module?.defaultTemplateKey) throw new CmsValidationError("A page module with an empty route prefix is required");
    const db = orm(database);
    const existing = await db
      .table("cms_pages")
      .project(expr.col("module_id"))
      .where(expr.eq(expr.col("route_path"), "/"))
      .limit(1)
      .first<{ module_id: string }>();
    if (existing?.module_id === module.id) return;
    if (existing) throw new CmsValidationError(`The home page must belong to module ${homeModuleKey}`);
    await createThemeHomeEntry(database, module.id, module.defaultTemplateKey);
    return;
  }
  if (!modules.some((item) => cmsModuleKindHasPages(item.type) && item.routePrefix === "")) {
    throw new CmsValidationError("A page module with an empty route prefix is required");
  }
  if (await cmsPageRouteExists(database, siteId, "/")) return;
  const module = modules
    .filter((item) => cmsModuleKindHasPages(item.type) && item.routePrefix === "" && item.defaultTemplateKey)
    .sort((left, right) => left.sortOrder - right.sortOrder || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))[0];
  if (!module?.defaultTemplateKey) return;
  await createThemeHomeEntry(database, module.id, module.defaultTemplateKey);
}

function createThemeHomeEntry(database: Database, moduleId: string, templateKey: string) {
  return createCmsEntryService(database).create(moduleId, {
    page: {
      routeKey: "/",
      templateKey,
    },
  });
}

async function assertThemeKeepsHomeModule(database: Database, siteId: string, definition: ThemeInstallDefinition, mode: CmsSyncMode) {
  const existing = (await createCmsModuleService(database).list(siteId, {})).items;
  const defined = new Map((definition.modules ?? []).map((module) => [module.key, module]));
  const prefixes = new Map<string, string>();
  for (const module of existing) {
    if (cmsModuleKindHasPages(module.type)) prefixes.set(module.key, module.routePrefix);
  }
  const existingKeys = new Set(existing.map(module => module.key));
  for (const [key, module] of defined) {
    if (mode === "add" && existingKeys.has(key)) continue;
    if (!cmsModuleKindHasPages(module.kind ?? "page")) {
      prefixes.delete(key);
      continue;
    }
    prefixes.set(key, module.routePrefix ?? "");
  }
  if (mode === "replace") {
    for (const key of prefixes.keys()) {
      const module = defined.get(key);
      if (!module || !cmsModuleKindHasPages(module.kind ?? "page")) prefixes.delete(key);
    }
  }
  const db = orm(database);
  const home = await db
    .table("cms_pages")
    .as("page")
    .project({ expression: expr.col("module.key"), as: "key" })
    .join("cms_modules", "module", expr.eq(expr.col("module.id"), expr.col("page.module_id")))
    .where(expr.eq(expr.col("page.route_path"), "/"))
    .limit(1)
    .first<{ key: string }>();
  if (home && prefixes.get(home.key) !== "") throw new CmsConflictError("CMS home page cannot be deleted");
  if (![...prefixes.values()].some((prefix) => prefix === "")) {
    throw new CmsValidationError("A page module with an empty route prefix is required");
  }
}

function templateInstances(templates: readonly ThemeInstallTemplate[] | undefined) {
  const instances = new Set<string>();
  for (const template of templates ?? []) {
    if (!moduleKeyPattern.test(template.key) || template.key.length > 128) {
      throw new CmsValidationError(`Invalid template key: ${template.key}`);
    }
    if (!moduleKeyPattern.test(template.instanceKey) || template.instanceKey.length > 128 || instances.has(template.instanceKey)) {
      throw new CmsValidationError(`Invalid or duplicate template instance: ${template.instanceKey}`);
    }
    const label = template.label.trim();
    if (!label || label.length > 128) throw new CmsValidationError(`Invalid template label: ${template.key}`);
    if ((template.key === errorTemplateKey) !== (template.instanceKey === errorTemplateKey)) {
      throw new CmsValidationError(`The error template instance must use the error directory: ${template.key}`);
    }
    instances.add(template.instanceKey);
  }
  return instances;
}

export function assertInstallableTheme(definition: ThemeInstallDefinition) {
  const modules = definition.modules ?? [];
  const instances = templateInstances(definition.templates);
  const keys = new Set<string>();
  for (const module of modules) {
    if (!moduleKeyPattern.test(module.key) || module.key.length > 128 || keys.has(module.key)) {
      throw new CmsValidationError(`Invalid or duplicate module key: ${module.key}`);
    }
    if (module.view !== undefined && module.view !== "table" && module.view !== "tree") throw new CmsValidationError(`Invalid module view: ${module.key}`);
    if (module.listCreatedAt !== undefined && !["asc", "desc"].includes(module.listCreatedAt)) throw new CmsValidationError(`Invalid list order: ${module.key}`);
    if ((!module.parentKey || module.parentKey === module.key) && module.key.length > 64) throw new CmsValidationError(`Module key exceeds the group key length: ${module.key}`);
    const name = module.name.trim();
    if (!name || name.length > 128) throw new CmsValidationError(`Invalid module name: ${module.key}`);
    const kind = module.kind ?? "page";
    moduleInstallVisibility(module, kind);
    if (isCmsModuleKind(kind) && cmsModuleKindRejectsPageFields(kind) && (module.routePrefix !== undefined || module.templateKey !== undefined || module.sitemap !== undefined)) {
      throw new CmsValidationError(`Model module cannot declare page fields: ${module.key}`);
    }
    if (isCmsModuleKind(kind) && cmsModuleKindRequiresRoutePrefix(kind)) {
      if (module.routePrefix === undefined) throw new CmsValidationError(`Page module requires routePrefix: ${module.key}`);
      assertRoutePrefix(module.routePrefix, module.key);
    }
    if (isCmsModuleKind(kind) && cmsModuleKindRequiresTemplate(kind) && !module.templateKey) throw new CmsValidationError(`Page module requires a template instance: ${module.key}`);
    if (module.templateKey === errorTemplateKey) throw new CmsValidationError(`The error template cannot be used by a page: ${module.key}`);
    if (module.templateKey !== undefined && !instances.has(module.templateKey)) {
      throw new CmsValidationError(`Unknown template instance: ${module.key}`);
    }
    keys.add(module.key);
  }
  for (const module of modules) {
    if (module.parentKey && !keys.has(module.parentKey)) throw new CmsValidationError(`Unknown parent module: ${module.parentKey}`);
    assertProperties(module.moduleProperties, module.key, keys);
    assertProperties(module.entryProperties, module.key, keys);
    validateCategoryLists(module.categoryLists ?? [], module.entryProperties ?? [], module.parentKey);
  }
  assertProperties(definition.site?.properties, "site", keys);
}

function assertRoutePrefix(prefix: string, key: string) {
  if (key === "page" && prefix) throw new CmsValidationError("The page module route prefix stays empty.");
  if (prefix.length > 255) throw new CmsValidationError(`Route prefix is too long: ${key}`);
  if (!prefix) return;
  const normalized = prefix.startsWith("/") ? prefix : `/${prefix}`;
  if (normalized === "/") return;
  const first = (normalized.split("/").filter(Boolean)[0] ?? "").toLowerCase();
  if (first.length < 3 || /^[a-z]{2}-[a-z]{2}$/.test(first)) throw new CmsValidationError(`Invalid route prefix: ${key}`);
}

function assertProperties(properties: readonly ThemeInstallProperty[] | undefined, owner: string, modules: ReadonlySet<string>) {
  assertPropertyMetadata(properties, owner, modules);
  for (const property of properties ?? []) {
    try { validateValueTypeNode(property, `${owner}.${property.key}`); }
    catch (error) { throw new CmsValidationError(error instanceof Error ? error.message : `Invalid property: ${owner}.${property.key}`); }
  }
}

function assertPropertyMetadata(properties: readonly ThemeInstallProperty[] | undefined, owner: string, modules: ReadonlySet<string>) {
  const keys = new Set<string>();
  for (const property of properties ?? []) {
    if (!propertyKeyPattern.test(property.key) || property.key.length > 128 || keys.has(property.key)) {
      throw new CmsValidationError(`Invalid or duplicate property key: ${owner}.${property.key}`);
    }
    if (!property.label.trim() || property.label.trim().length > 128) {
      throw new CmsValidationError(`Invalid property: ${owner}.${property.key}`);
    }
    if (property.summary) {
      const summaryError = cmsSummaryRoleError(property.summary, property.type, `${owner}.${property.key}`);
      if (summaryError) throw new CmsValidationError(summaryError);
    }
    keys.add(property.key);
    assertSchema(property, `${owner}.${property.key}`, modules);
  }
}

function assertSchema(schema: ThemeInstallValueSchema | undefined, owner: string, modules: ReadonlySet<string>) {
  if (!schema) return;
  if (!manifestPropertyTypes.has(schema.type)) throw new CmsValidationError(`Invalid property: ${owner}`);
  if (schema.locale && !isCmsLocalizableValueType(schema.type)) {
    throw new CmsValidationError(`${schema.type} meta property cannot be localized`);
  }
  const resource = cmsValueBehavior(schema.type)?.resource;
  const reference = Boolean(resource && cmsResourceDeclaresReference(resource));
  if (reference && !schema.reference) throw new CmsValidationError(`Module property requires reference: ${owner}`);
  if (!reference && schema.reference) throw new CmsValidationError(`Only module properties can declare reference: ${owner}`);
  if (schema.reference && !modules.has(schema.reference)) throw new CmsValidationError(`Unknown theme module reference: ${owner} -> ${schema.reference}`);
  assertPropertyMetadata(schema.fields, owner, modules);
  assertSchema(schema.items, `${owner}.items`, modules);
}

function sameModule(current: StoredModule, input: ReturnType<typeof moduleInput>) {
  const page = isCmsModuleKind(input.type) && cmsModuleKindUsesRoutePrefix(input.type);
  return current.name === input.name
    && current.type === input.type
    && current.visibility === input.visibility
    && (current.parentKey ?? null) === (input.parentKey ?? null)
    && current.routePrefix === (page ? input.routePrefix ?? "" : "")
    && (current.defaultTemplateKey ?? null) === (page ? input.defaultTemplateKey ?? null : null);
}

function moduleInstallVisibility(module: ThemeInstallModule, kind: string) {
  const visibility = module.visibility ?? "public";
  if (visibility !== "public" && visibility !== "private") throw new CmsValidationError(`Invalid module visibility: ${module.key}`);
  if (isCmsModuleKind(kind) && cmsModuleKindFixedVisibility(kind) === "public" && visibility !== "public") throw new CmsValidationError(`Page module visibility must be public: ${module.key}`);
  return visibility;
}

function valueTypeNode(source: ThemeInstallValueSchema): Record<string, unknown> {
  const node: Record<string, unknown> = { type: source.type };
  if (source.locale) node.locale = true;
  if (source.reference) node.reference = source.reference;
  if (source.fields) {
    node.fields = source.fields.map((field) => ({
      ...valueTypeNode(field),
      key: field.key,
      label: field.label,
      ...(field.required ? { required: true } : {}),
      ...(field.default !== undefined ? { default: field.default } : {}),
    }));
  }
  if (source.items) node.items = valueTypeNode(source.items);
  if (source.options?.length) node.options = source.options.map((option) => ({ label: option.label, value: option.value }));
  if (source.columns?.length) node.columns = [...source.columns];
  if (source.columnForm) node.columnForm = source.columnForm;
  if (source.presentation) node.presentation = source.presentation;
  if (source.minItems !== undefined) node.minItems = source.minItems;
  if (source.maxItems !== undefined) node.maxItems = source.maxItems;
  if (source.maxDepth !== undefined) node.maxDepth = source.maxDepth;
  if (source.min !== undefined) node.min = source.min;
  if (source.max !== undefined) node.max = source.max;
  if (source.step !== undefined) node.step = source.step;
  if (source.unit !== undefined) node.unit = source.unit;
  if (source.area !== undefined) node.area = source.area;
  return node;
}

export function moduleInput(module: ThemeInstallModule) {
  const kind = module.kind ?? "page";
  return {
    key: module.key,
    name: module.name,
    type: kind,
    visibility: moduleInstallVisibility(module, kind),
    parentKey: module.parentKey ?? null,
    ...(isCmsModuleKind(kind) && cmsModuleKindUsesRoutePrefix(kind) ? {
      routePrefix: module.routePrefix ?? "",
      defaultTemplateKey: module.templateKey,
      includeInSitemap: module.sitemap !== false,
    } : {}),
  };
}

export function orderedModules(modules: readonly ThemeInstallModule[]) {
  const pending = [...modules];
  const ready: ThemeInstallModule[] = [];
  const keys = new Set<string>();
  while (pending.length) {
    const index = pending.findIndex((module) => !module.parentKey || module.parentKey === module.key || keys.has(module.parentKey));
    const module = index < 0 ? undefined : pending[index];
    if (!module) throw new CmsValidationError("Theme module parent is missing");
    pending.splice(index, 1);
    if (keys.has(module.key)) throw new CmsValidationError(`Duplicate theme module: ${module.key}`);
    keys.add(module.key);
    ready.push(module);
  }
  return ready;
}

export { themeInstallSchema } from "./validator.ts";

async function listAll<T>(load: (offset: number) => Promise<{ items: readonly T[]; total: number }>) {
  const items: T[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await load(offset);
    items.push(...page.items);
    if (items.length >= page.total || page.items.length < 100) break;
  }
  return items;
}
