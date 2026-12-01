import { requestService } from "../http/function";

export type CmsSeoProfileCatalog = Readonly<{
  version: string;
  profiles: readonly Readonly<{
    key: string;
    label: string;
    schemaType: string;
    description: string;
    requiredProperties: readonly string[];
    recommendedProperties: readonly string[];
    starter: Readonly<Record<string, unknown>>;
  }>[];
  variables: readonly string[];
}>;

export type CmsSeoSite = Readonly<{
  siteId: string;
  schemaVersion: string;
  content: Readonly<Record<string, unknown>>;
  robotsTxt: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsSeoModule = Readonly<{
  moduleId: string;
  moduleKey: string;
  moduleName: string;
  includeInSitemap: boolean;
  productSnippetCheck: boolean;
  content: Readonly<Record<string, unknown>> | null;
}>;

export type CmsSeoPage = Readonly<{
  pageId: string;
  routePath: string;
  moduleKey: string;
  moduleName: string;
  includeInSitemap: boolean;
  noindex: boolean;
  content: Readonly<Record<string, unknown>> | null;
}>;

export type CmsSeoGeneratedLocale = Readonly<{
  locale: string;
  title: string;
  description: string;
  keywords: string;
}>;

export type CmsSeoLocale = Readonly<{
  pageId: string;
  locale: string;
  title: string | null;
  description: string | null;
  keywords: string | null;
  image: { id: string; reference?: string } | null;
  noindex: boolean;
}>;

export type KeywordPage = { path: string; locale: string; title: string | null; module: string };
export const cmsSeoApi = {
  keywordPages: (keyword: string, page: number) => requestService<{ items: KeywordPage[]; total: number; pageSize: number }>(
    "GET", "admin/cms-seo/keyword-pages", { keyword, page }),
  profile: {
    list: () => requestService<CmsSeoProfileCatalog>("GET", "admin/cms-seo/profile-list"),
  },
  site: {
    get: () => requestService<CmsSeoSite>("GET", "admin/cms-seo/site-get"),
    update: (input: Readonly<{ expectedRevision: number; content: unknown; robotsTxt: string }>) =>
      requestService<CmsSeoSite>("PATCH", "admin/cms-seo/site-update", input),
  },
  module: {
    list: () => requestService<readonly CmsSeoModule[]>("GET", "admin/cms-seo/module-list"),
    save: (input: Readonly<{ moduleId: string; includeInSitemap?: boolean; productSnippetCheck?: boolean; content?: unknown | null }>) =>
      requestService<Pick<CmsSeoModule, "moduleId" | "includeInSitemap" | "productSnippetCheck" | "content">>("PATCH", "admin/cms-seo/module-save", input),
  },
  page: {
    list: () => requestService<readonly CmsSeoPage[]>("GET", "admin/cms-seo/page-list"),
    read: (input: Readonly<{ pageId: string }>) => requestService<CmsSeoPage>("GET", "admin/cms-seo/page-read", input),
    save: (input: Readonly<{ pageId: string; includeInSitemap: boolean; noindex: boolean; content: unknown | null }>) =>
      requestService<{ pageId: string; includeInSitemap: boolean; noindex: boolean; content: Readonly<Record<string, unknown>> | null }>("PATCH", "admin/cms-seo/page-save", input),
  },
  locale: {
    list: (input: Readonly<{ pageId: string }>) =>
      requestService<readonly CmsSeoLocale[]>("GET", "admin/cms-seo/locale-list", input),
    save: (input: Readonly<{
      pageId: string;
      locale: string;
      title?: string | null;
      description?: string | null;
      keywords?: string | null;
      image?: { id: string; reference?: string } | null;
      noindex?: boolean;
    }>) => requestService<CmsSeoLocale | { pageId: string; locale: string; deleted: true }>("PATCH", "admin/cms-seo/locale-save", input),
    generate: (input: Readonly<{ pageId: string; locales?: readonly string[] }>) =>
      requestService<{ locales: readonly CmsSeoGeneratedLocale[] }>("POST", "admin/cms-seo/locale-generate", input),
  },
};
