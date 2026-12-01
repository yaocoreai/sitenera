import { listAllFieldDefinitions } from "../../field/lib/field-list";
import type { TemplateInstance } from "../../theme/data/template-instances";
import { cmsApi } from "@admin/api/modules/cms";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { defaultTemplateOptionLabel } from "./template-options";

const pageSize = 100;
const siteModulesFreshMs = 5 * 60_000;

export const siteModulesQueryPrefix = (siteId: string) => ["cms", "site-modules", siteId] as const;

export const siteModulesQueryKey = (siteId: string, status: "all" | "active" = "all") =>
  [...siteModulesQueryPrefix(siteId), status] as const;

const siteModuleLists = new Map<string, { at: number; items: Awaited<ReturnType<typeof cmsApi.module.list>>["items"] }>();
const siteModuleRequests = new Map<string, Promise<Awaited<ReturnType<typeof cmsApi.module.list>>["items"]>>();
const siteModuleGeneration = new Map<string, number>();

export function forgetSiteModules(siteId: string) {
  siteModuleGeneration.set(siteId, (siteModuleGeneration.get(siteId) ?? 0) + 1);
  siteModuleLists.delete(siteId);
  siteModuleRequests.delete(siteId);
}

export async function listAllSiteModules(siteId: string) {
  const fresh = siteModuleLists.get(siteId);
  if (fresh && Date.now() - fresh.at < siteModulesFreshMs) return fresh.items;
  const pending = siteModuleRequests.get(siteId);
  if (pending) return pending;
  const generation = siteModuleGeneration.get(siteId) ?? 0;
  const request = cmsApi.module.list({ siteId }).then((result) => {
    if ((siteModuleGeneration.get(siteId) ?? 0) === generation) {
      siteModuleLists.set(siteId, { at: Date.now(), items: result.items });
    }
    return result.items;
  }).finally(() => {
    if (siteModuleRequests.get(siteId) === request) siteModuleRequests.delete(siteId);
  });
  siteModuleRequests.set(siteId, request);
  return request;
}

export function siteModulesQueryOptions(siteId: string) {
  return {
    queryKey: siteModulesQueryKey(siteId),
    queryFn: () => listAllSiteModules(siteId),
    staleTime: 5 * 60_000,
  };
}

export function activeSiteModulesQueryOptions(siteId: string) {
  return {
    ...siteModulesQueryOptions(siteId),
    select: (modules: Awaited<ReturnType<typeof listAllSiteModules>>) => modules.filter((module) => module.status === "active"),
  };
}

export async function listAllModuleProperties(siteId: string, ownerId?: string) {
  return listAllFieldDefinitions({ siteId, ownerType: "siteModule", ...(ownerId ? { ownerId } : {}) });
}

export function siteTemplateNames(
  templates: readonly { readonly key: string; readonly name?: unknown }[],
  seeds: readonly { instanceKey: string; label: string }[] = [],
) {
  const seedLabels = new Map(seeds.map(({ instanceKey, label }) => [instanceKey, label]));
  return Object.fromEntries(
    templates.flatMap(({ key, name }) => {
      const seedLabel = seedLabels.get(key);
      const label = seedLabel ? `${seedLabel} / ${defaultTemplateOptionLabel}` : name;
      return typeof label === "string" && label ? [[key, label] as const] : [];
    }),
  );
}

type SiteTemplate = Pick<TemplateInstance, "id" | "key" | "themeId" | "name" | "revision">;

export async function listThemeTemplateOptions(themeId: string) {
  const templates = await listAllPages<SiteTemplate>((page) => cmsApi.template.list({
    themeId,
    page,
    pageSize,
    content: false,
  }));
  return templates.filter((template) => template.key !== errorTemplateKey);
}

export async function listSiteTemplateOptions(siteId: string) {
  const themes = await listAllPages<{ id: string }>((page) => cmsApi.theme.list({
    siteId,
    page,
    pageSize,
    status: "active",
  }));
  const templates = (await Promise.all(themes.map((theme) => listThemeTemplateOptions(theme.id)))).flat();
  return [...new Map(templates.map((template) => [template.key, template])).values()]
    .sort((left, right) => left.key.localeCompare(right.key));
}

async function listAllPages<T>(load: (page: number) => Promise<{ items: readonly T[]; total: number }>) {
  const first = await load(1);
  const totalPages = Math.ceil(first.total / pageSize);
  if (totalPages <= 1) return [...first.items];
  const remaining = await Promise.all(
    Array.from({ length: totalPages - 1 }, (_, index) => load(index + 2)),
  );
  return [first.items, ...remaining.map((response) => response.items)].flat();
}
