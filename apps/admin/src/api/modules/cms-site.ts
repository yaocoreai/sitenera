import { requestService } from "../http/function";
import type { CmsCanonicalPolicy } from "../../features/cms/public.ts";
import type { SiteLocaleRouting } from "../../features/cms/public.ts";
import type { CmsRecordStatus } from "../../features/cms/public.ts";

export type CmsConsent = Readonly<{
  consentPolicy: Readonly<{ reference: string; id: string }>;
  cookiePolicy?: Readonly<{ reference: string; id: string }>;
  version: number;
  maxAgeDays: number;
}>;

export type CmsSiteStatus = CmsRecordStatus;
export type { CmsCanonicalPolicy };

export type CmsSiteDomain = Readonly<{
  id: string;
  host: string;
  defaultLocale: string | null;
  canonicalPolicy: CmsCanonicalPolicy;
  redirectTo: string | null;
  redirectStatusCode: number | null;
  recoveryEnabled: boolean;
  indexNowFileId: string | null;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsLocaleRouting = SiteLocaleRouting;

export type CmsSite = Readonly<{
  id: string;
  remark: string | null;
  defaultLocale: string;
  supportedLocales: readonly string[];
  localeRouting: CmsLocaleRouting;
  defaultCurrency: string;
  publishedThemeId: string | null;
  consent: CmsConsent | null;
  status: CmsSiteStatus;
  lifecycleState: "operational";
  revision: number;
  domains: readonly CmsSiteDomain[];
  publicOrigin?: string;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsSiteUpdate = Readonly<{
  expectedRevision: number;
  domains?: readonly (Pick<CmsSiteDomain, "host" | "canonicalPolicy"> & Partial<Pick<CmsSiteDomain, "id" | "revision" | "defaultLocale" | "redirectTo" | "redirectStatusCode" | "recoveryEnabled">>)[];
  remark?: string | null;
  supportedLocales?: readonly string[];
  localeRouting?: CmsLocaleRouting;
  status?: CmsSiteStatus;
  idempotencyKey?: string;
}>;

const currentSiteFreshMs = 60_000;
let siteGeneration = 0;
let pendingSite: Promise<CmsSite> | undefined;
let cachedSite: { value: CmsSite; at: number } | undefined;

function requestCurrentSite() {
  return requestService<CmsSite>("GET", "admin/cms-site/read");
}

export function readCurrentCmsSite() {
  if (cachedSite && Date.now() - cachedSite.at < currentSiteFreshMs) return Promise.resolve(cachedSite.value);
  if (pendingSite) return pendingSite;
  const generation = siteGeneration;
  const request = requestCurrentSite().then((site) => {
    if (generation === siteGeneration) cachedSite = { value: site, at: Date.now() };
    return site;
  }).finally(() => {
    if (pendingSite === request) pendingSite = undefined;
  });
  pendingSite = request;
  return request;
}

export function forgetCurrentCmsSite() {
  siteGeneration += 1;
  cachedSite = undefined;
  pendingSite = undefined;
}

export const cmsSiteApi = {
  read: () => requestCurrentSite(),
  readCurrent: () => readCurrentCmsSite(),
  update: (input: CmsSiteUpdate) =>
    requestService<CmsSite>("PATCH", "admin/cms-site/update", input),
};
