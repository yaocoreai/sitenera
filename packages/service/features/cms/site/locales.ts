import type { SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { cmsConfigFrom, readSiteRecord } from "./document.ts";

export type CmsSiteLocales = Readonly<{
  defaultLocale: string;
  supportedLocales: readonly string[];
  localeRouting: SiteLocaleRouting;
}>;

export async function readCmsSiteLocales(database: Database, _siteId?: string, cache?: Cache): Promise<CmsSiteLocales | undefined> {
  const site = await readSiteRecord(cmsConfigFrom(database, cache));
  if (!site) return undefined;
  return {
    defaultLocale: site.value.defaultLocale,
    supportedLocales: site.value.supportedLocales,
    localeRouting: site.value.localeRouting,
  };
}
