import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { cmsModuleKindHasPages, type CmsModuleKind } from "../contract/module-kind.ts";
import type { CmsSyncMode } from "../contract/sync-mode.ts";
import { checkModuleEntryParents, routePrefixForModule } from "../module/service.ts";
import { assertEnabledLocaleSegment, assertPublicRouteSegment, joinRoutePath } from "../public-path.ts";
import { CmsConflictError } from "../shared.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import type { ThemeInstallModule } from "./service.ts";

export async function preflightThemeModules(database: Database, modules: readonly ThemeInstallModule[], mode: CmsSyncMode) {
  if (!modules.length) return;
  const db = orm(database);
  const existing = await db.table("cms_modules").select("id", "key", "type", "parent_key", "route_prefix")
    .getResult<{ id: string; key: string; type: CmsModuleKind; parent_key: string | null; route_prefix: string }>();
  const byKey = new Map(existing.results.map(row => [row.key, row]));
  const locales = (await readCmsSiteLocales(database))?.supportedLocales ?? [];
  const routeChanges = [];
  for (const module of modules) {
    const current = byKey.get(module.key);
    if (current && mode === "add") continue;
    const kind = module.kind ?? "page";
    const prefix = routePrefixForModule(module.key, kind, module.routePrefix, "");
    if (prefix) {
      assertPublicRouteSegment(prefix, "routePrefix");
      assertEnabledLocaleSegment(prefix, locales, "routePrefix");
    }
    if (!current) continue;
    const removesPages = cmsModuleKindHasPages(current.type) && !cmsModuleKindHasPages(kind);
    if (removesPages || prefix !== current.route_prefix) routeChanges.push({ id: current.id, prefix, removesPages });
    const parentKey = module.parentKey ?? null;
    if (parentKey !== current.parent_key) {
      await checkModuleEntryParents(database, current.id, parentKey ? byKey.get(parentKey)?.id : undefined);
    }
  }
  if (!routeChanges.length) return;
  const pages = await db.table("cms_pages").select("id", "module_id", "route_key", "route_path")
    .getResult<{ id: string; module_id: string; route_key: string; route_path: string }>();
  const occupied = new Map(pages.results.map(page => [page.route_path, page.id]));
  const owners = new Map<string, typeof pages.results[number][]>();
  for (const page of pages.results) {
    const group = owners.get(page.module_id) ?? [];
    group.push(page);
    owners.set(page.module_id, group);
  }
  for (const { id, prefix, removesPages } of routeChanges) {
    const current = owners.get(id) ?? [];
    if (removesPages && current.length) throw new CmsConflictError("Module with CMS pages cannot become a model");
    const next = new Map<string, string>();
    for (const page of current) {
      const path = joinRoutePath(prefix, page.route_key);
      assertPublicRouteSegment(path);
      assertEnabledLocaleSegment(path, locales);
      const owner = occupied.get(path) ?? next.get(path);
      if (owner && owner !== page.id) throw new CmsConflictError("CMS page path already exists");
      next.set(path, page.id);
    }
    for (const page of current) occupied.delete(page.route_path);
    for (const [path, pageId] of next) occupied.set(path, pageId);
  }
}
