import type { SectionInstance } from "./slots.ts";

export type PublicCacheMode = any;

export type PublicCache = Readonly<{ mode: PublicCacheMode; tags: readonly string[] }>;

export type PublicLocale = Readonly<{ code: string; og: string; prefixed: boolean }>;

export type PublicRoute = Readonly<{
  baseUrl: string;
  path: string;
  url: string;
  requestUrl?: string;
  canonical?: string;
  query?: Readonly<Record<string, string>>;
  location?: string;
}>;

export type PublicSite = Readonly<{
  id: string;
  defaultLocale?: string;
  supportedLocales?: readonly string[];
  localeRouting?: any;
  localeHosts?: readonly Readonly<{ locale: string; host: string }>[];
  defaultCurrency?: string;
  publishedThemeId?: string;
  fields?: Readonly<Record<string, unknown>>;
}>;

export type PublicDomain = Readonly<{
  id: string;
  host: string;
  defaultLocale?: string;
  canonicalPolicy?: string;
}>;

export type PublicModule = Readonly<{
  id: string;
  key: string;
  name: string;
  routePrefix: string;
  fields: Readonly<Record<string, unknown>>;
}>;

export type PublicModuleIndex = Readonly<{
  id: string;
  key: string;
  name: string;
  routePrefix: string;
  parentKey: string | null;
  listCreatedAt?: "asc" | "desc";
  categoryLists?: readonly { key: string; field: string }[];
}>;

export type PageAncestor = Readonly<{ id: string; title: string; path: string }>;

export type SeoPagination = Readonly<{
  number: number;
  heading?: string;
  firstItemTitle?: string;
  itemList?: Readonly<Record<string, unknown>>;
}>;

export type SeoDocument = Readonly<{
  incomplete?: true;
  urls?: Readonly<{ canonical: string; alternates: readonly Readonly<{ hreflang: string; href: string }>[] }>;
  pagination?: SeoPagination;
}>;

export type PublicEntry = Readonly<{
  id: string;
  createdAt?: string;
  fields: Readonly<Record<string, unknown>>;
}>;

export type PublicRefs = Readonly<{
  asset?: Readonly<Record<string, readonly unknown[] | undefined>>;
  module?: Readonly<Record<string, readonly unknown[]>>;
  survey?: readonly unknown[];
}>;

export type PublicDocument = Readonly<{
  id: string;
  setting: Readonly<Record<string, unknown>>;
  settingBinds: Readonly<Record<string, unknown>>;
  messages: Readonly<Record<string, unknown>>;
  slots: Readonly<Record<string, readonly unknown[]>>;
  hiddens?: readonly string[];
}>;

export type PublicTemplate = PublicDocument & Readonly<{ key: string; instanceKey: string }>;

export type PublicPageDocument = Readonly<{
  id: string;
  routePath: string;
  templateKey: string;
  instanceKey: string;
  slots?: Readonly<Record<string, readonly unknown[]>>;
  hiddens?: readonly string[];
}>;

type RequestContext = Readonly<{
  site: PublicSite;
  domain: PublicDomain;
  locale: PublicLocale;
  route: PublicRoute;
}>;

export type SitemapDocument =
  | Readonly<{ type: "index"; urls: readonly string[] }>
  | Readonly<{
      type: "urlset";
      urls: readonly Readonly<{
        loc: string;
        lastmod?: string;
        alternates: readonly Readonly<{ hreflang: string; href: string }>[];
      }>[];
    }>;

export type AnalyticsSettings = Readonly<{ enabled: boolean; consent: any }>;

export type ConsentVisit = Readonly<{
  mode: any;
  analytics: any;
  prompt: boolean;
  unselected?: readonly string[];
}>;

export type PublicPayload =
  | (Readonly<{
      kind: "error";
      status: number;
      reason: string;
      cache: PublicCache;
      analytics?: AnalyticsSettings;
      consent?: unknown;
      consentVisit?: ConsentVisit;
      template?: PublicTemplate;
      theme?: PublicDocument;
      refs?: PublicRefs;
      injections?: readonly unknown[];
      entry?: PublicEntry;
      module?: PublicModule;
      modules?: readonly PublicModuleIndex[];
      page?: PublicPageDocument;
      parentModule?: PublicModule | null;
      parentEntry?: PublicEntry | null;
      preview?: true;
      previewTicket?: string;
      sectionExample?: true;
    }> & Partial<RequestContext>)
  | (Readonly<{ kind: "redirect"; status: number; cache: PublicCache }> & Partial<RequestContext> & Readonly<{ route: PublicRoute }>)
  | (Readonly<{
      kind: "file";
      status: 200;
      contentType: string;
      body?: string;
      read?: Readonly<{ address: string }>;
      cache: PublicCache;
    }> & Partial<RequestContext> & Readonly<{ route: PublicRoute }>)
  | (Readonly<{ kind: "robots"; status: 200; body: string; cache: PublicCache }> & Partial<RequestContext>)
  | (Readonly<{ kind: "sitemap"; status: 200; document: SitemapDocument; body?: string; cache: PublicCache }> & Partial<RequestContext>)
  | (Readonly<{ kind: "merchant"; status: 200; document: any; cache: PublicCache }> & Partial<RequestContext>)
  | (Readonly<{
      kind: "manifest";
      status: 200;
      contentType: string;
      document: unknown;
      cache: PublicCache;
    }> & Partial<RequestContext> & Readonly<{ route: PublicRoute; site: PublicSite }>)
  | (RequestContext & Readonly<{
      kind: "page";
      status: 200;
      module: PublicModule;
      entry: PublicEntry;
      modules: readonly PublicModuleIndex[];
      childList: Readonly<{ moduleId: string; moduleKey: string; ids: readonly string[] }> | null;
      parentModule: PublicModule | null;
      parentEntry: PublicEntry | null;
      ancestors?: readonly PageAncestor[];
      sectionLists?: Readonly<Record<string, Readonly<{ section: SectionInstance; data: unknown }>>>;
      sectionData?: Readonly<Record<string, unknown>>;
      seoDocument?: SeoDocument;
      page: PublicPageDocument;
      theme: PublicDocument;
      template: PublicTemplate;
      refs: PublicRefs;
      seo: unknown;
      seoFields?: Readonly<Record<string, unknown>>;
      seoNoindex?: boolean;
      seoNoindexLocales?: readonly string[];
      consent: unknown;
      consentVisit?: ConsentVisit;
      analytics: AnalyticsSettings;
      injections: readonly unknown[];
      cache: PublicCache;
      preview?: true;
      previewTicket?: string;
    }>);

export type PagePayload = Extract<PublicPayload, { kind: "page" }>;
export type ErrorPayload = Extract<PublicPayload, { kind: "error" }>;
