import type { ErrorPayload, PagePayload, PublicRefs, SeoPagination } from "@platform/theme/payload.ts";
import { themeManifest } from "@platform/theme/manifest-registry.ts";
import { hostLocaleAlternates, localeAlternates } from "@platform/theme/locale-url.ts";
import { imageField, mediaAddress } from "@platform/theme/ui/media.ts";
import { documentLanguage } from "@platform/theme/ui/link.ts";
import { asRecord, entryTitle, findAsset, localeHref, publicHref, readString } from "@platform/theme/refs.ts";
import { seoContract } from "@platform/theme/seo-contract.ts";
import { pageBreadcrumbs } from "./breadcrumbs.ts";
import { isJsonLdReference, jsonLdBase, resolveJsonLdId } from "./json-ld-context.ts";
import { formatKeywords, renderSeoTemplateValue } from "./template.ts";

export type SeoMeta = Readonly<{ property?: string; name?: string; content: string }>;

export type SeoHead = Readonly<{
  title: string;
  description: string;
  keywords: string;
  robots: string;
  canonical: string;
  icons: readonly Readonly<{ rel: string; href: string; sizes?: string }>[];
  alternates: readonly Readonly<{ hreflang: string; href: string }>[];
  meta: readonly SeoMeta[];
  jsonLd: readonly string[];
}>;

export type PreparedSeoPayload = PagePayload & Readonly<{ preparedSeoHead?: SeoHead }>;

type SeoImage = Readonly<{ url: string; alt: string; width?: number; height?: number; contentType?: string }>;

type IconSource = Readonly<{
  refs?: PublicRefs;
  site?: Readonly<{ fields?: Readonly<Record<string, unknown>> }>;
  route?: Readonly<{ baseUrl?: string }>;
}>;

export function pageSeoHead(payload: PreparedSeoPayload | ErrorPayload): SeoHead | undefined {
  return "seo" in payload ? payload.preparedSeoHead ?? seoHead(payload) : undefined;
}

export function seoHead(payload: PagePayload): SeoHead {
  const { urls, pagination } = payload.seoDocument ?? {};
  const documentCanonical = publishedAbsolute(urls?.canonical ?? "");
  const seo = renderedSeo(payload, documentCanonical, pagination);
  const site = payload.site.fields ?? {};
  const title = resolvedTitle(seo, payload);
  const description = resolvedDescription(seo, payload);
  const keywords = resolvedKeywords(seo, payload);
  const { canonical, alternates } = seoDocumentLinks(payload, documentCanonical, pagination);
  const seoImage = assetImage(payload, payload.seoFields?.image);
  const visibleImage = assetImage(payload, payload.entry.fields[seoContract.entry.image]);
  const share = seoImage ?? visibleImage ?? assetImage(payload, site[seoContract.site.shareImage]);
  const home = isDomainRoot(canonical);
  return {
    title,
    description,
    keywords,
    robots: publishedRobots(payload, seo.robots),
    canonical,
    icons: iconLinks(seo.icons, payload),
    alternates: urls ? urls.alternates.filter((link) => publishedAbsolute(link.href) && alternates.some((base) => base.hreflang === link.hreflang)) : alternates,
    meta: socialMeta(seo, payload, title, description, canonical, share),
    jsonLd: jsonLdBlocks(breadcrumbBlocks(seo.jsonLd, payload, canonical), {
      title,
      canonical,
      image: absoluteHttp(absolutePath(share?.url ?? "", payload)),
      language: documentLanguage(payload.locale),
      productName: entryTitle(payload.module.key, payload.entry.fields),
      productImage: absoluteHttp(absolutePath((seoImage ?? visibleImage)?.url ?? "", payload)),
      siteName: concrete(site[seoContract.site.title]),
      alternateName: siteAlternateName(canonical, concrete(site[seoContract.site.title])),
      home,
    }),
  };
}

export function seoDocumentLinks(payload: PagePayload, canonical = "", pagination?: SeoPagination) {
  const source = asRecord(payload.seo);
  const context = seoTemplateContext(payload, canonical, pagination);
  const origin = readString(payload.route?.baseUrl) || "http://localhost";
  function renderLink(value: unknown) {
    try {
      return renderSeoTemplateValue(value, context, origin);
    } catch {
      return value;
    }
  }
  return {
    canonical: canonical ||
      publishedAbsolute(absolutePath(publishedHref(concrete(renderLink(source?.canonical)), payload), payload)) ||
      publishedAbsolute(absolutePath(publishedHref(readString(payload.route?.canonical), payload), payload)),
    alternates: headAlternates(renderLink(source?.alternates), payload),
  };
}

function renderedSeo(payload: PagePayload, canonical: string, pagination?: SeoPagination) {
  const { pagination: pageRecipe, canonical: _canonical, alternates: _alternates, ...source } = asRecord(payload.seo) ?? {};
  try {
    const origin = readString(payload.route?.baseUrl) || "http://localhost";
    const context = seoTemplateContext(payload, canonical, pagination);
    const recipe = asRecord(pageRecipe);
    const paged = pagination && Number.isSafeInteger(pagination.number) && pagination.number > 1 && recipe;
    const template = paged ? {
      ...source,
      title: readString(recipe.title).trim() || source.title,
      description: readString(recipe.description).trim() || source.description,
    } : source;
    const rendered = renderSeoTemplateValue(template, context, origin,
      (node, key) => key === "@graph" ||
        ((key === "@context" || key === "@base") && node[key] === null) ||
        (key === "itemListElement" && [node["@type"]].flat().some(isBreadcrumbType)));
    return asRecord(rendered) ?? source;
  } catch {
    return source;
  }
}

function seoTemplateContext(payload: PagePayload, canonical: string, pagination: SeoPagination | undefined) {
  return {
    ...payload,
    route: canonical ? { ...payload.route, canonical } : payload.route,
    seo: { ...asRecord(payload.seo), fields: payload.seoFields ?? {} },
    list: { itemList: pagination?.itemList },
    pagination,
  };
}

function resolvedTitle(seo: Readonly<Record<string, unknown>>, payload: PagePayload) {
  const templated = concrete(seo.title);
  if (templated) return templated;
  const entry = payload.entry.fields ?? {};
  const visible = entryTitle(payload.module.key, entry) || concrete(entry[seoContract.entry.title]);
  const siteTitle = concrete((payload.site.fields ?? {})[seoContract.site.title]);
  return visible || siteTitle || themeManifest().package.name;
}

function resolvedDescription(seo: Readonly<Record<string, unknown>>, payload: PagePayload) {
  const templated = concrete(seo.description);
  if (templated) return templated;
  const entry = payload.entry.fields ?? {};
  const visible = concrete(entry[seoContract.entry.description]);
  const siteDescription = concrete((payload.site.fields ?? {})[seoContract.site.description]);
  return visible || siteDescription;
}

function resolvedKeywords(seo: Readonly<Record<string, unknown>>, payload: PagePayload) {
  const templated = concrete(seo.keywords);
  return formatKeywords(templated || payload.seoFields?.keywords);
}

function siteHref(value: string, payload: PagePayload) {
  return localeHref(publicHref(value), payload);
}

function publishedHref(value: string, payload: PagePayload) {
  const href = siteHref(value, payload);
  if (href) return href;
  const raw = value.trim();
  const origin = readString(payload.route?.baseUrl);
  if (!raw || !origin) return "";
  try {
    const url = new URL(raw);
    if (url.origin !== origin || url.username || url.password) return "";
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return raw;
  } catch {
    return "";
  }
}

function absolutePath(href: string, payload: IconSource) {
  if (!href || !href.startsWith("/")) return href;
  const origin = readString(payload.route?.baseUrl).replace(/\/$/, "");
  return origin ? `${origin}${href}` : href;
}

function absoluteHttp(href: string) {
  return href.startsWith("https://") || href.startsWith("http://") ? href : "";
}

function publishedAbsolute(href: string) {
  if (!absoluteHttp(href)) return "";
  try {
    const url = new URL(href);
    if (url.username || url.password) return "";
    if (!url.hash) return href;
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

function siteAlternateName(canonical: string, siteName: string) {
  try {
    const host = new URL(canonical).hostname.toLowerCase();
    if (!host || host === siteName.toLowerCase()) return "";
    return host;
  } catch {
    return "";
  }
}

function isDomainRoot(href: string) {
  try {
    const url = new URL(href);
    return url.pathname === "/" && url.search === "" && url.hash === "";
  } catch {
    return false;
  }
}

function concrete(value: unknown) {
  const text = readString(value).trim();
  if (!text || text.includes("{{") || text.includes("{%")) return "";
  return text;
}

function publishedRobots(payload: PagePayload, value: unknown) {
  const content = robotContent(value);
  if (!payload.preview && !payload.seoNoindex && !currentLocaleBlocked(payload)) return content;
  const tokens = content.split(",").map((item) => item.trim()).filter(Boolean).filter((item) => item.toLowerCase() !== "index" && item.toLowerCase() !== "all");
  if (!tokens.some((item) => item.toLowerCase() === "noindex")) tokens.unshift("noindex");
  return tokens.join(", ");
}

function robotContent(value: unknown) {
  const record = asRecord(value);
  const list = Array.isArray(record?.robots) ? record.robots : Array.isArray(value) ? value : [];
  return list.flatMap((item) => {
    if (typeof item === "string") return concrete(item) ? [item.trim()] : [];
    const content = concrete(asRecord(item)?.content);
    return content ? [content] : [];
  }).join(", ");
}

function socialMeta(seo: Readonly<Record<string, unknown>>, payload: PagePayload, title: string, description: string, canonical: string, share: SeoImage | undefined) {
  const openGraph = asRecord(seo.openGraph) ?? {};
  const twitter = asRecord(seo.twitter) ?? {};
  const meta: SeoMeta[] = [];
  const type = concrete(openGraph.type);
  if (type) meta.push({ property: "og:type", content: type });
  const ogTitle = concrete(openGraph.title) || title;
  if (ogTitle) meta.push({ property: "og:title", content: ogTitle });
  const ogDescription = concrete(openGraph.description) || description;
  if (ogDescription) meta.push({ property: "og:description", content: ogDescription });
  const ogUrl = absoluteHttp(absolutePath(siteHref(concrete(openGraph.url), payload), payload)) || canonical;
  if (ogUrl) meta.push({ property: "og:url", content: ogUrl });
  const siteName = concrete(openGraph.site_name) || concrete(payload.site.fields?.[seoContract.site.title]);
  if (siteName) meta.push({ property: "og:site_name", content: siteName });
  const ogLocale = concrete(openGraph.locale) || payload.locale.og || regionLocale(payload.locale.code);
  if (ogLocale) meta.push({ property: "og:locale", content: ogLocale });
  for (const item of alternateLocales(payload, ogLocale)) meta.push({ property: "og:locale:alternate", content: item });
  const shared = share ? { ...share, url: absoluteHttp(absolutePath(share.url, payload)) } : undefined;
  const listed = images(openGraph.images, payload)[0] ?? (shared?.url ? shared : undefined);
  if (listed) pushImage(meta, "property", "og:image", listed);
  const card = concrete(twitter.card);
  if (card) meta.push({ name: "twitter:card", content: card });
  const twitterTitle = concrete(twitter.title) || (card ? ogTitle : "");
  if (twitterTitle) meta.push({ name: "twitter:title", content: twitterTitle });
  const twitterDescription = concrete(twitter.description) || (card ? ogDescription : "");
  if (twitterDescription) meta.push({ name: "twitter:description", content: twitterDescription });
  const twitterImage = images(twitter.image ?? twitter.images, payload)[0] ?? (card ? listed : undefined);
  if (twitterImage) pushImage(meta, "name", "twitter:image", twitterImage);
  return meta;
}

function alternateLocales(payload: PagePayload, current: string) {
  const code = payload.locale.code.toLowerCase();
  const blocked = blockedLocales(payload);
  const hosts = payload.site.localeHosts ?? [];
  const origin = readString(payload.route?.baseUrl);
  const onPublishingHost = payload.site.localeRouting === "host" && hosts.some((item) => item.host.trim().toLowerCase().replace(/\.$/, "") === originHostname(origin));
  const published = onPublishingHost ? new Set(hosts.map((item) => item.locale.trim().toLowerCase())) : undefined;
  return (payload.site.supportedLocales ?? []).flatMap((item) => {
    const locale = item.trim().toLowerCase();
    if (blocked.has(locale) || (published && !published.has(locale))) return [];
    const og = regionLocale(locale);
    if (!og || og === current || locale === code) return [];
    return [og];
  });
}

function regionLocale(locale: string | undefined) {
  const text = (locale ?? "").toLowerCase();
  const match = /^([a-z]{2})-([a-z]{2})$/.exec(text);
  if (match) return `${match[1]}_${match[2].toUpperCase()}`;
  return /^[a-z]{2}$/.test(text) ? text : "";
}

function images(value: unknown, payload: PagePayload) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.flatMap((item) => {
    const row = asRecord(item) ?? (typeof item === "string" ? { url: item } : undefined);
    if (!row) return [];
    const url = absoluteHttp(absolutePath(mediaAddress(concrete(row.url)), payload));
    if (!url) return [];
    return [imageRecord(url, concrete(row.alt), dimension(row.width), dimension(row.height), concrete(row.type))];
  });
}

function pushImage(meta: SeoMeta[], key: "property" | "name", name: string, image: SeoImage) {
  meta.push({ [key]: name, content: image.url });
  if (image.alt) meta.push({ [key]: `${name}:alt`, content: image.alt });
  if (key !== "property") return;
  if (image.width) meta.push({ property: `${name}:width`, content: String(image.width) });
  if (image.height) meta.push({ property: `${name}:height`, content: String(image.height) });
}

function headAlternates(value: unknown, payload: PagePayload) {
  if (payload.seoNoindex) return [];
  const generated = generatedAlternates(payload);
  if (generated.length) return generated;
  const blocked = blockedLocales(payload);
  const supported = (payload.site.supportedLocales ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (supported.length >= 2 && supported.every((item) => blocked.has(item))) return [];
  return alternateLinks(value, payload).filter((item) => !blocked.has(item.hreflang.toLowerCase()));
}

function alternateLinks(value: unknown, payload: PagePayload) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    const hreflang = readString(row?.hreflang).trim();
    const href = absoluteHttp(absolutePath(publicHref(readString(row?.href)), payload));
    if (!hreflang || !href || !/^[A-Za-z0-9-]+$/.test(hreflang)) return [];
    return [{ hreflang, href }];
  });
}

function generatedAlternates(payload: PagePayload) {
  const origin = readString(payload.route?.baseUrl).replace(/\/$/, "");
  const path = readString(payload.route?.path);
  const blocked = blockedLocales(payload);
  const supported = (payload.site.supportedLocales ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean);
  const locales = supported.filter((item) => !blocked.has(item));
  const siteDefault = readString(payload.site.defaultLocale).trim();
  if (!origin || !path || supported.length < 2 || locales.length < 1 || !siteDefault) return [];
  const hosts = payload.site.localeHosts ?? [];
  if (payload.site.localeRouting === "host" && hosts.some((item) => item.host.trim().toLowerCase().replace(/\.$/, "") === originHostname(origin))) {
    const protocol = origin.startsWith("http://") ? "http:" : "https:";
    return hostLocaleAlternates({
      protocol,
      path,
      siteDefault,
      locales,
      hosts,
      blocked: [...blocked],
    });
  }
  const domainDefault = readString(payload.domain?.defaultLocale).trim().toLowerCase();
  const unprefixed = domainDefault && supported.includes(domainDefault) ? domainDefault : siteDefault;
  return localeAlternates({ origin, path, siteDefault, unprefixed, locales, blocked: [...blocked] });
}

function originHostname(origin: string) {
  try {
    return new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

function blockedLocales(payload: PagePayload) {
  const source = payload.seoNoindex ? payload.site.supportedLocales ?? [] : payload.seoNoindexLocales ?? [];
  return new Set(source.map((item) => item.trim().toLowerCase()).filter(Boolean));
}

function currentLocaleBlocked(payload: PagePayload) {
  const code = payload.locale.code.trim().toLowerCase();
  return Boolean(code) && (payload.seoNoindexLocales ?? []).some((item) => item.trim().toLowerCase() === code);
}

function iconLinks(value: unknown, payload: PagePayload) {
  const listed = Array.isArray(value) ? value.flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const href = absolutePath(mediaAddress(concrete(row.href)), payload);
    if (!href) return [];
    const sizes = concrete(row.sizes);
    return [{ rel: concrete(row.rel) || "icon", href, ...(sizes ? { sizes } : {}) }];
  }) : [];
  if (listed.length) return listed;
  return siteIconLinks(payload);
}

export function siteIconLinks(payload: IconSource) {
  const favicon = assetImage(payload, payload.site?.fields?.[seoContract.site.favicon]);
  const apple = assetImage(payload, payload.site?.fields?.[seoContract.site.appleTouchIcon]);
  const icons = [
    ...(favicon ? [iconLink("icon", favicon, payload)] : []),
    ...(apple ? [iconLink("apple-touch-icon", apple, payload)] : []),
  ];
  if (icons.some((icon) => icon.rel === "icon")) return icons;
  return [{ rel: "icon", href: "/_/public/cms-site/icon" }, ...icons];
}

function iconLink(rel: string, image: SeoImage, payload: IconSource) {
  const href = absolutePath(image.url, payload);
  const sizes = iconSize(image);
  return { rel, href, ...(sizes ? { sizes } : {}) };
}

function iconSize(image: SeoImage) {
  if (image.contentType === "image/svg+xml") return "any";
  if (image.width && image.height && image.width === image.height && image.width % 48 === 0) return `${image.width}x${image.height}`;
  return "";
}

function assetImage(payload: IconSource, value: unknown) {
  const image = imageField(payload, value);
  if (!image.src) return undefined;
  const row = asRecord(value);
  const file = asRecord(row?.file);
  const asset = findAsset(payload, file ?? value);
  return imageRecord(image.src, image.alt, dimension(asset?.width), dimension(asset?.height), asset?.contentType ?? "");
}

function imageRecord(url: string, alt: string, width: number | undefined, height: number | undefined, contentType: string): SeoImage {
  return { url, alt, ...(width ? { width } : {}), ...(height ? { height } : {}), ...(contentType ? { contentType } : {}) };
}

function dimension(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return undefined;
}

type JsonLdPage = Readonly<{
  title: string;
  canonical: string;
  image: string;
  language: string;
  productName: string;
  productImage: string;
  siteName: string;
  alternateName: string;
  home: boolean;
}>;

function isBreadcrumbType(value: unknown) {
  return typeof value === "string" && value.replace(/^https?:\/\/schema\.org\//, "") === "BreadcrumbList";
}

function mapBreadcrumbNodes(
  value: unknown,
  documentUrl: string | null,
  update: (node: Record<string, unknown>, base: string | null) => Record<string, unknown> | undefined,
  inheritedBase = documentUrl,
): unknown {
  if (Array.isArray(value)) return value.map(item => mapBreadcrumbNodes(item, documentUrl, update, inheritedBase)).filter(item => item !== undefined);
  const node = asRecord(value);
  if (!node) return value;
  const base = jsonLdBase(node["@context"], inheritedBase, documentUrl);
  const updated = update(node, base);
  if (!updated) return undefined;
  const result = { ...updated };
  for (const key of ["@graph", "breadcrumb"]) {
    if (!Object.hasOwn(updated, key)) continue;
    const child = mapBreadcrumbNodes(updated[key], documentUrl, update, base);
    if (child === undefined || (Array.isArray(child) && !child.length)) delete result[key];
    else result[key] = child;
  }
  if (Object.hasOwn(updated, "@graph") && Object.keys(result).every(key => key === "@context")) return undefined;
  return result;
}

function breadcrumbBlocks(value: unknown, payload: PagePayload, canonical: string) {
  let automaticItems: ReturnType<typeof breadcrumbItems> | undefined;
  const omitted = new Set<string>();
  const defined = new Set<string>();
  const documentUrl = payload.route?.requestUrl || payload.route?.url || null;
  const resolved = mapBreadcrumbNodes(value, documentUrl, (node, base) => {
    const types = [node["@type"]].flat();
    const id = resolveJsonLdId(readString(node["@id"]), base);
    let result = node;
    if (types.some(isBreadcrumbType) && !Object.hasOwn(node, "itemListElement")) {
      automaticItems ??= breadcrumbItems(payload, canonical);
      if (automaticItems.length) result = { ...node, itemListElement: automaticItems };
      else {
        const otherTypes = types.filter(type => !isBreadcrumbType(type));
        if (!otherTypes.length) {
          if (id) omitted.add(id);
          return undefined;
        }
        result = { ...node, "@type": otherTypes.length === 1 ? otherTypes[0] : otherTypes };
      }
    }
    if (id && !isJsonLdReference(result)) defined.add(id);
    return result;
  });
  if (!omitted.size) return resolved;
  return mapBreadcrumbNodes(resolved, documentUrl, (node, base) => {
    const id = resolveJsonLdId(readString(node["@id"]), base);
    return isJsonLdReference(node) && omitted.has(id) && !defined.has(id) ? undefined : node;
  });
}

function breadcrumbItems(payload: PagePayload, canonical: string) {
  const crumbs = pageBreadcrumbs(payload);
  if (!canonical || crumbs.length < 2 || !crumbs.at(-1)?.current) return [];
  const items = crumbs.flatMap(crumb => {
    const href = crumb.current ? canonical : absoluteHttp(absolutePath(crumb.href, payload));
    return href ? [{ name: crumb.label, item: href }] : [];
  });
  return items.length < 2 ? [] : items.map((crumb, index) => ({ "@type": "ListItem", position: index + 1, ...crumb }));
}

function jsonLdBlocks(value: unknown, page: JsonLdPage) {
  const provided = Array.isArray(value) ? value.flatMap((item) => {
    const row = asRecord(item);
    return row ? [row] : [];
  }) : [];
  const blocks = provided.length ? provided.map((item) => completeJsonLd(item, page)) : [completeJsonLd({ "@type": "WebPage" }, page)];
  if (page.home && page.siteName && page.canonical && !blocks.some((item) => item["@type"] === "WebSite")) {
    blocks.push(completeJsonLd({ "@type": "WebSite", name: page.siteName, url: page.canonical }, page));
  }
  return blocks.flatMap(serializeJsonLd);
}

const jsonLdTypes = ["Article", "WebPage", "WebSite", "Organization"] as const;
type JsonLdType = (typeof jsonLdTypes)[number];

const jsonLdCompletion = {
  Article: { headline: true, mainEntity: true, titleName: false, pageUrl: false, homeUrl: false, siteName: false, alternateName: false, image: true, language: true },
  WebPage: { headline: false, mainEntity: false, titleName: true, pageUrl: true, homeUrl: false, siteName: false, alternateName: false, image: false, language: true },
  WebSite: { headline: false, mainEntity: false, titleName: false, pageUrl: false, homeUrl: true, siteName: true, alternateName: true, image: false, language: true },
  Organization: { headline: false, mainEntity: false, titleName: false, pageUrl: false, homeUrl: true, siteName: true, alternateName: false, image: false, language: false },
} satisfies Record<JsonLdType, {
  headline: boolean;
  mainEntity: boolean;
  titleName: boolean;
  pageUrl: boolean;
  homeUrl: boolean;
  siteName: boolean;
  alternateName: boolean;
  image: boolean;
  language: boolean;
}>;

function jsonLdFact(type: string) {
  return Object.hasOwn(jsonLdCompletion, type) ? jsonLdCompletion[type as JsonLdType] : undefined;
}

export function completeJsonLd(item: Record<string, unknown>, page: JsonLdPage) {
  const type = readString(item["@type"]);
  const next: Record<string, unknown> = item["@context"] ? { ...item } : { "@context": "https://schema.org", ...item };
  if (type === "Product") {
    if (!next.name && page.productName) next.name = page.productName;
    if (!next.image && page.productImage) next.image = page.productImage;
    if (!next.url && page.canonical) next.url = page.canonical;
  }
  const fact = jsonLdFact(type);
  if (fact?.headline && !next.headline && page.title) next.headline = page.title;
  if (fact?.mainEntity && !next.mainEntityOfPage && page.canonical) next.mainEntityOfPage = page.canonical;
  if (fact?.titleName && !next.name && page.title) next.name = page.title;
  if (fact?.pageUrl && !next.url && page.canonical) next.url = page.canonical;
  if (fact?.homeUrl && !next.url && page.home && page.canonical) next.url = page.canonical;
  if (fact?.siteName && !next.name && page.siteName) next.name = page.siteName;
  if (fact?.alternateName && !next.alternateName && page.alternateName) next.alternateName = page.alternateName;
  if (fact?.image && !next.image && page.image) next.image = page.image;
  if (fact?.language && !next.inLanguage && page.language) next.inLanguage = page.language;
  return next;
}

function serializeJsonLd(item: Readonly<Record<string, unknown>>) {
  let text = "";
  try {
    text = JSON.stringify(item);
  } catch {
    return [];
  }
  if (!text || text.includes("{{") || text.includes("{%")) return [];
  return [text.replaceAll("<", "\\u003c")];
}
