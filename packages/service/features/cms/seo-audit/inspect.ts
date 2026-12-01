import { titleIdentity, compareLocalizedTitles } from "./title.ts";
import { attr, elements, textContent } from "./html.ts";
import { parseLinkHeader } from "./link-header.ts";
import { inspectStructuredData } from "./structured-data.ts";
import { productJsonLd, schemaNodeContext, schemaPropertyContext } from "./product-json-ld.ts";
import { inspectProductSnippets } from "./product-snippet.ts";
import { inspectRichResults } from "./rich-results.ts";
import { productMicrodata } from "./product-microdata.ts";
import { productRdfa } from "./product-rdfa.ts";
import { readBody } from "./response.ts";
import { isSitemapAddress, readSitemapAddresses, type SitemapAlternate, type SitemapAlternates } from "./sitemap.ts";
import { inspectSitemapMedia } from "./sitemap-media.ts";
import { inspectRobots, robotsSitemaps, type RobotsCache } from "./robots.ts";
import { inspectRobotsDirectives } from "./robots-directives.ts";
import type { AuditRule } from "./rules.ts";
import { parse, type DefaultTreeAdapterTypes as Html } from "parse5";

export type Target = {
  url: string; kind: "page" | "index" | "sitemap";
  alternates: readonly { hreflang: string; href: string }[];
};
export type Finding = { rule: AuditRule; evidence: string };
export type Signals = {
  titleLength: number; descriptionLength: number; responseMs: number;
  schemaTypes: string[]; followLinks: string[]; indexable: boolean; googleIndexable?: boolean;
};
export type Result = { description?: string; signals?: Signals; status: number | null; title: string; issues: Finding[] };

function resolve(raw: string | undefined, base: string, previewOrigin?: string) {
  if (!raw?.trim()) return "";
  try {
    const url = new URL(raw, base);
    if (previewOrigin && url.origin === previewOrigin && !url.username && !url.password)
      return new URL(base).origin + url.pathname + url.search + url.hash;
    return url.href;
  } catch { return ""; }
}

function sitemapLink(page: string, links: SitemapAlternate[], target: string, preview?: string,
  invalid?: (evidence: string) => void): [string, SitemapAlternate[]] | undefined {
  if (!isSitemapAddress(page)) return;
  const source = resolve(page, target, preview);
  const observed = links.flatMap(link => {
    const hreflang = link.hreflang.trim().toLowerCase();
    const href = isSitemapAddress(link.href) ? new URL(link.href) : undefined;
    if (!/^(?:[a-z]{2,3}(?:-[a-z0-9]{2,8})*|x-default)$/.test(hreflang) || !href || href.username || href.password || href.hash) {
      invalid?.(source + " · " + (hreflang || "missing hreflang") + " · " + (link.href || "missing href"));
      return [];
    }
    return [{ hreflang, href: resolve(href.href, target, preview) }];
  });
  if (links.length && !observed.some(link => link.href === source && link.hreflang !== "x-default"))
    invalid?.(source + " · missing self-reference");
  if (new Set(observed.map(link => link.hreflang)).size !== observed.length)
    invalid?.(source + " · duplicate hreflang");
  return [source, observed];
}

function rememberSitemapLinks(cache: InspectionOptions["sitemapLinkCache"], url: string, entries: SitemapAlternates) {
  if (!cache) return;
  if (!cache.has(url) && cache.size >= 4) cache.delete(cache.keys().next().value!);
  cache.set(url, entries);
}

function checkSitemap(target: Target, body: string, children: string[], add: (rule: AuditRule, evidence: string) => void, options: InspectionOptions) {
  const expectedRoot = target.kind === "index" ? "sitemapindex" : "urlset";
  const actual = new Set<string>();
  const localized: SitemapAlternates = new Map();
  const invalid = (evidence: string) => add("Invalid sitemap hreflang", evidence);
  const format = readSitemapAddresses(body, target.url, url => {
    if (!isSitemapAddress(url)) {
      add("Invalid sitemap", url || target.url);
      return;
    }
    const href = options.previewOrigin ? resolve(url, target.url, options.previewOrigin) : url;
    if (actual.has(href)) add("Duplicate sitemap URL", url);
    actual.add(href);
  }, evidence => add("Invalid sitemap", evidence), {
    alternates: (url, links) => {
      const entry = sitemapLink(url, links, target.url, options.previewOrigin, invalid);
      if (entry) localized.set(...entry);
    },
    media: (url, entries) => inspectSitemapMedia(url, entries, add, target.url),
  });
  if (!format) return;
  rememberSitemapLinks(options.sitemapLinkCache, target.url, localized);
  for (const [source, links] of localized) {
    const self = links.filter(link => link.href === source && link.hreflang !== "x-default");
    for (const link of links) {
      const reverse = link.href === source || link.hreflang === "x-default" ? undefined : localized.get(link.href);
      if (reverse && self.some(locale => !reverse.some(back => back.href === source && back.hreflang === locale.hreflang)))
        invalid(source + " · missing sitemap return link from " + link.href);
    }
  }
  if (format === "sitemapindex" && target.kind === "sitemap" && options.compareSitemap !== false) {
    add("Invalid sitemap", format);
    return;
  }
  if (options.compareSitemap !== false && (format === expectedRoot || (format === "text" && target.kind === "sitemap"))) {
    const expected = new Set(children);
    for (const url of expected) if (!actual.has(url)) add("Missing from sitemap", url);
    for (const url of actual) if (!expected.has(url)) add("Unexpected sitemap URL", url);
  }
  const discovery = format === "sitemapindex" ? options.discoveredSitemaps : options.discovered;
  if (!discovery) return;
  const page = new URL(target.url);
  for (const raw of actual) {
    const href = sitemapDiscoveryUrl(raw, page, options.previewOrigin);
    if (href) discovery.add(href);
  }
}

function sitemapDiscoveryUrl(raw: string, page: URL, previewOrigin?: string) {
  if (!isSitemapAddress(raw) || new URL(raw).hash) return;
  return internalLink(raw, page.href, page, previewOrigin);
}

async function discoverRobotsSitemaps(target: Target, request: typeof fetch, signal: AbortSignal, options: InspectionOptions,
  add: (rule: AuditRule, evidence: string) => void) {
  const discovered = options.discoveredSitemaps;
  if (target.kind !== "index" || !discovered) return;
  const page = new URL(target.url);
  const robotsSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  try {
    const suggestions = await robotsSitemaps(page.origin, request, robotsSignal, options.robots, options.previewOrigin);
    for (const suggestion of suggestions) {
      const href = sitemapDiscoveryUrl(suggestion, page, options.previewOrigin);
      if (href) discovered.add(href);
    }
  } catch (error) {
    if (!signal.aborted) add("Cannot verify robots.txt", error instanceof Error ? error.message : page.origin);
  }
}

function internalLink(raw: string | undefined, base: string, page: URL, previewOrigin?: string) {
  const href = resolve(raw, base, previewOrigin);
  if (!href) return;
  const url = new URL(href);
  url.hash = "";
  if (!["https:", "http:"].includes(url.protocol) || url.origin !== page.origin || url.username || url.password ||
    url.href === page.href || /^\/(?:_|%5f)/i.test(url.pathname)) return;
  return url.href;
}

const canonicalAlternateParameters = ["hreflang", "lang", "media", "type"];
const sitemapAccept = "application/xml,text/xml,application/gzip,text/plain,application/rss+xml,application/atom+xml";
const linkCheckBudgetMs = 40000;
const linkTargetTimeoutMs = 5000;
const hasRel = (element: Html.Element, token: string) => attr(element, "rel")?.toLowerCase().split(/\s+/).includes(token);

function pageLinkSignals(tags: Html.Element[], headers: Headers, pageUrl: string, base: string, previewOrigin?: string) {
  const html = tags.filter(el => el.tagName === "link");
  const canonicals = html.filter(el => hasRel(el, "canonical") && canonicalAlternateParameters.every(name => attr(el, name) === undefined))
    .map(el => resolve(attr(el, "href"), base, previewOrigin));
  const alternates = html.filter(el => hasRel(el, "alternate") && attr(el, "hreflang"))
    .map(el => ({ hreflang: attr(el, "hreflang")!.toLowerCase(), href: resolve(attr(el, "href"), base, previewOrigin) }));
  const htmlCanonicals = new Set(canonicals);
  const htmlAlternates = new Set(alternates.map(({ hreflang, href }) => hreflang + "\t" + href));
  for (const { href: target, relations, parameters } of parseLinkHeader(headers.get("link"))) {
    const href = resolve(target, pageUrl, previewOrigin);
    if (relations.includes("canonical") && canonicalAlternateParameters.every(name => !parameters.has(name)) && !htmlCanonicals.has(href)) {
      canonicals.push(href);
    }
    if (!relations.includes("alternate")) continue;
    for (const language of parameters.get("hreflang") ?? []) {
      const hreflang = language.trim().toLowerCase();
      if (hreflang && !htmlAlternates.has(hreflang + "\t" + href)) alternates.push({ hreflang, href });
    }
  }
  return { canonicals, alternates };
}

function isRedirect(status: number, location: string | null) {
  return [301, 302, 303, 307, 308].includes(status) || (status === 300 && Boolean(location));
}

async function redirectFinding(
  sourceHref: string, firstLocation: string | null, request: typeof fetch, signal: AbortSignal, accept: string, previewOrigin?: string,
): Promise<Finding | undefined> {
  const source = new URL(sourceHref);
  source.hash = "";
  let href = source.href;
  let location = firstLocation;
  const visited = new Set([href]);
  const maxHops = 10;
  for (let hops = 0; ; hops++) {
    const value = location?.trim() ?? "";
    const nextHref = value && !/\s/.test(value) ? resolve(value, href, previewOrigin) : "";
    const next = nextHref ? new URL(nextHref) : undefined;
    if (!next || !["http:", "https:"].includes(next.protocol) || next.username || next.password) {
      return { rule: "Redirect error", evidence: "Invalid or missing Location · " + href + " → " + (value || "—") };
    }
    next.hash = "";
    if (next.origin !== source.origin || /^\/(?:_|%5f)/i.test(next.pathname)) return;
    if (visited.has(next.href)) return { rule: "Redirect error", evidence: "Loop · " + [...visited, next.href].join(" → ") };
    if (hops >= maxHops) return { rule: "Redirect error", evidence: "Exceeds " + maxHops + " hops · " + [...visited, next.href].join(" → ") };
    href = next.href;
    visited.add(href);
    try {
      const response = await request(href, { redirect: "manual", signal, headers: { accept } });
      const status = response.status;
      location = response.headers.get("location");
      await response.body?.cancel();
      if (!isRedirect(status, location)) {
        return response.ok ? undefined : { rule: "Redirect destination error", evidence: status + " · " + href };
      }
    } catch (error) {
      return { rule: "Cannot verify redirect destination", evidence: href + " · " + (error instanceof Error ? error.message : String(error)) };
    }
  }
}

type Probe = {
  identity?: ReturnType<typeof titleIdentity>; status: number; location: string | null; productNames?: string[];
  alternates?: ReturnType<typeof pageLinkSignals>["alternates"]; googleBlocked?: boolean;
};
export type ProbeCache = Map<string, Probe>;
export type InspectionOptions = {
  sourceLocale?: string; outsideSitemap?: boolean; home?: boolean; configuredJsonLd?: unknown; productSnippetCheck?: boolean;
  probes?: ProbeCache; robots?: RobotsCache; discovered?: Set<string>; discoveredSitemaps?: Set<string>;
  compareSitemap?: boolean; request?: typeof fetch; previewOrigin?: string;
  sitemapUrl?: string | (() => Promise<string | undefined>); sitemapLinkCache?: Map<string, SitemapAlternates>;
};

function readSitemapBody(response: Response, url: string) {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const gzip = !response.headers.get("content-encoding") &&
    (type === "application/gzip" || type === "application/x-gzip" || new URL(url).pathname.endsWith(".gz"));
  return readBody(response, gzip ? "gzip" : undefined);
}

async function publishedSitemapLinks(pageUrl: string, request: typeof fetch, signal: AbortSignal, options: InspectionOptions) {
  const url = typeof options.sitemapUrl === "function" ? await options.sitemapUrl() : options.sitemapUrl;
  if (!url || new URL(url).origin !== new URL(pageUrl).origin) return [];
  const cached = options.sitemapLinkCache?.get(url);
  if (cached) return cached.get(pageUrl) ?? [];
  const entries: SitemapAlternates = new Map();
  const response = await request(url, { redirect: "manual", signal, headers: { accept: sitemapAccept } });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(url + " · HTTP " + response.status);
  }
  const format = readSitemapAddresses(await readSitemapBody(response, url), url, () => {}, () => {}, {
    alternates: (source, links) => {
      const entry = sitemapLink(source, links, url, options.previewOrigin);
      if (entry) entries.set(...entry);
    },
  });
  if (!format) throw new Error(url + " · Invalid sitemap");
  rememberSitemapLinks(options.sitemapLinkCache, url, entries);
  return entries.get(pageUrl) ?? [];
}

function responseIndexingDirectives(tags: Html.Element[], headers: Headers) {
  return inspectRobotsDirectives(headers.get("x-robots-tag"), tags.filter(el => el.tagName === "meta").map(el => ({
    agent: attr(el, "name")?.trim().toLowerCase() ?? "", content: attr(el, "content") ?? "",
  })).filter(({ agent }) => agent === "robots" || agent === "googlebot" || agent === "bingbot"));
}

async function probePage(url: string, signal: AbortSignal, options: InspectionOptions): Promise<Probe> {
  const response = await (options.request ?? fetch)(url, { redirect: "manual", signal });
  const probe = { status: response.status, location: response.headers.get("location") };
  if (!response.ok) { await response.body?.cancel(); return probe; }
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type && type !== "text/html" && type !== "application/xhtml+xml") {
    await response.body?.cancel();
    return { ...probe, alternates: pageLinkSignals([], response.headers, url, url, options.previewOrigin).alternates,
      googleBlocked: responseIndexingDirectives([], response.headers).googleBlocked };
  }
  const all = elements(parse(await readBody(response)));
  const head = all.find(el => el.tagName === "head");
  const tags = head ? elements(head) : [];
  const names = new Set<string>();
  for (const el of all) {
    if (el.tagName !== "script" || attr(el, "type")?.toLowerCase() !== "application/ld+json") continue;
    try { entityTypes(JSON.parse(textContent(el)), { productNames: names }); } catch {   }
  }
  const base = resolve(attrValue(tags, "base", "href"), url, options.previewOrigin) || url;
  const { alternates } = pageLinkSignals(tags, response.headers, url, base, options.previewOrigin);
  return { ...probe, identity: titleIdentity(tags, all), productNames: [...names], alternates,
    googleBlocked: responseIndexingDirectives(tags, response.headers).googleBlocked };
}

async function linkStatus(url: string, signal: AbortSignal, options: InspectionOptions) {
  const response = await (options.request ?? fetch)(url, { redirect: "manual", signal });
  await response.body?.cancel();
  return { status: response.status, location: response.headers.get("location") };
}

function entityTypes(
  value: unknown,
  options: { productNames?: Set<string>; configured?: true } = {},
  types = new Set<string>(),
  inherited?: ReturnType<typeof schemaNodeContext>["descendants"],
) {
  for (const node of Array.isArray(value) ? value : [value]) {
    if (!node || typeof node !== "object") continue;
    const { properties, descendants, types: declared, fields } = schemaNodeContext(node, inherited);
    if (fields.some(field => field.name === "@value")) continue;
    for (const name of declared) {
      if (name.includes("{")) continue;
      if (options.configured && name === "BreadcrumbList" && !fields.some(field => field.name === "itemListElement")) continue;
      types.add(name);
      const productName = fields.find(field => field.name === "name")?.value;
      if (name === "Product" && typeof productName === "string" && productName.trim()) options.productNames?.add(productName.trim());
    }
    for (const field of fields) {
      if (field.name === "@graph") entityTypes(field.value, options, types, schemaPropertyContext(field.key, properties, descendants));
    }
  }
  return types;
}

function localeScript(locale: string | undefined) {
  try { return locale ? new Intl.Locale(locale).maximize().script : undefined; }
  catch { return undefined; }
}

function normalizedCopy(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function linkCheckEvidence(label: string, urls: readonly string[]) {
  if (!urls.length) return "";
  const lines = [`${label} (${urls.length})`];
  let remaining = 12000;
  let omitted = 0;
  for (const url of urls) {
    if (url.length + 1 > remaining) {
      omitted++;
      continue;
    }
    lines.push(url);
    remaining -= url.length + 1;
  }
  if (omitted) lines.push(`${omitted} more URLs omitted`);
  return lines.join("\n");
}

export async function inspectTarget(target: Target, children: string[], parentSignal?: AbortSignal, options: InspectionOptions = {}): Promise<Result> {
  const result: Result = { status: null, title: "", issues: [] };
  let omitted = 0;
  const add = (rule: AuditRule, evidence = "") => {
    if (result.issues.length < 100 || !result.issues.some(item => item.rule === rule)) {
      result.issues.push({ rule, evidence: evidence.slice(0, 2048) });
    } else omitted++;
  };
  const timeout = AbortSignal.timeout(20000);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  const started = performance.now();
  const request = options.request ?? fetch;
  const hints = target.kind === "index" && options.discoveredSitemaps
    ? discoverRobotsSitemaps(target, request, signal, options, add) : undefined;
  try {
    const accept = target.kind === "page" ? "text/html" : sitemapAccept;
    const response = await request(target.url, { redirect: "manual", signal, headers: { accept } });
    if (hints) await hints;
    parentSignal?.throwIfAborted();
    result.status = response.status;
    if (!response.ok) {
      const location = response.headers.get("location");
      const redirect = isRedirect(response.status, location);
      add(redirect ? "Unexpected redirect" : "HTTP error", [response.status, location].filter(Boolean).join(" → "));
      await response.body?.cancel();
      if (redirect) {
        const finding = await redirectFinding(target.url, location, request, signal, accept, options.previewOrigin);
        parentSignal?.throwIfAborted();
        if (finding) add(finding.rule, finding.evidence);
      }
      return result;
    }
    if (target.kind === "page" && response.status !== 200) {
      add("Unexpected page status", String(response.status));
    }
    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (target.kind === "page" && mediaType && !["text/html", "application/xhtml+xml"].includes(mediaType)) {
      add("Unexpected page content type", mediaType);
      await response.body?.cancel();
      return result;
    }
    const body = target.kind === "page" ? await readBody(response) : await readSitemapBody(response, target.url);
    const responseMs = Math.round(performance.now() - started);
    if (target.kind !== "page") checkSitemap(target, body, children, add, options);
    else {
      const crawlIssues = await inspectRobots(target.url, options.request ?? fetch, signal, options.robots, options.previewOrigin);
      parentSignal?.throwIfAborted();
      for (const finding of crawlIssues) add(finding.rule, finding.evidence);
      const tree = parse(body);
      const all = elements(tree);
      const documentRoot = all.find(el => el.tagName === "html");
      const language = documentRoot && attr(documentRoot, "lang")?.trim().toLowerCase();
      const expectedLanguages = target.alternates.filter(link => link.href === target.url && link.hreflang !== "x-default")
        .map(link => link.hreflang.toLowerCase());
      if (!language) add("Missing document language");
      else if (expectedLanguages.length && !expectedLanguages.some(locale => language === locale || language.startsWith(locale + "-"))) {
        add("Document language mismatch", expectedLanguages.join(", ") + " → " + language);
      }
      const head = all.find(el => el.tagName === "head");
      const tags = head ? elements(head) : [];
      const base = resolve(attrValue(tags, "base", "href"), target.url, options.previewOrigin) || target.url;
      const title = tags.find(el => el.tagName === "title");
      result.title = title?.childNodes.map(n => "value" in n ? n.value : "").join("").trim().slice(0, 512) ?? "";
      if (!result.title) add("Missing title");
      if (tags.filter(el => el.tagName === "title").length > 1) add("Multiple title tags");
      const headings = all.filter(el => el.tagName === "h1");
      if (!headings.some(el => textContent(el).trim() || attr(el, "aria-label")?.trim() ||
        elements(el).some(child => child.tagName === "img" && attr(child, "alt")?.trim()))) add("Missing or empty H1");
      if (headings.length > 1) add("Multiple H1 headings", String(headings.length));
      const meta = tags.filter(el => el.tagName === "meta");
      const descriptions = meta.filter(el => attr(el, "name")?.toLowerCase() === "description");
      result.description = attrValue(descriptions, "meta", "content")?.trim() ?? "";
      if (!result.description) add("Missing description");
      if (descriptions.length > 1) add("Multiple description tags");
      const robots = responseIndexingDirectives(meta, response.headers);
      for (const evidence of robots.blocked) add("Indexing blocked", evidence);
      if (robots.expired !== undefined) add("Search visibility expired", "Googlebot · unavailable_after: " + new Date(robots.expired).toISOString());
      const { canonicals, alternates: declared } = pageLinkSignals(tags, response.headers, target.url, base, options.previewOrigin);
      if (canonicals.length !== 1 || canonicals[0] !== new URL(target.url).href)
        add("Canonical mismatch", canonicals.join(", ") || "—");
      let comparedAlternates: SitemapAlternate[] | undefined = declared;
      if (!declared.length && target.alternates.length && options.sitemapUrl) {
        try {
          comparedAlternates = await publishedSitemapLinks(target.url, request, signal, options);
        } catch (error) {
          parentSignal?.throwIfAborted();
          add("Cannot verify sitemap hreflang", error instanceof Error ? error.message : target.url);
          comparedAlternates = undefined;
        }
      }
      if (comparedAlternates) {
        for (const expected of target.alternates) {
          const values = comparedAlternates.filter(link => link.hreflang === expected.hreflang.toLowerCase()).map(link => link.href);
          if (values.length !== 1 || values[0] !== new URL(expected.href).href)
            add("Language link mismatch", expected.hreflang + ": " + expected.href + " → " + (values.join(", ") || "—"));
        }
      }
      const page = new URL(target.url);
      const internal = new Set<string>();
      const followLinks = new Set<string>();
      const schemaTypes = new Set<string>();
      const publishedEntities = new Set<string>();
      const documents: unknown[] = [];
      const productNames = new Set<string>();
      for (const el of all) {
        if (el.tagName === "img" && attr(el, "alt") === undefined) {
          add("Missing image alt attribute", attr(el, "src") ?? attr(el, "srcset") ?? "");
        }
        if (el.tagName === "a") {
          const href = internalLink(attr(el, "href"), base, page, options.previewOrigin);
          if (href) {
            internal.add(href);
            if (!hasRel(el, "nofollow")) followLinks.add(href);
          }
        }
        if (el.tagName === "script" && attr(el, "type")?.toLowerCase() === "application/ld+json") {
          try {
            const document: unknown = JSON.parse(textContent(el));
            documents.push(document);
            entityTypes(document, { productNames }, publishedEntities);
          } catch { add("Invalid JSON-LD"); }
        }
      }
      const productGraph = productJsonLd(documents, base);
      for (const type of productGraph.schemaTypes) schemaTypes.add(type);
      if (productGraph.hasProducts) publishedEntities.add("Product");
      const configuredEntities = entityTypes(options.configuredJsonLd, { configured: true });
      if (!publishedEntities.has("Product") && !configuredEntities.has("Product") && options.configuredJsonLd &&
        productJsonLd([options.configuredJsonLd], base).hasProducts) {
        configuredEntities.add("Product");
      }
      for (const type of configuredEntities) {
        if (!publishedEntities.has(type)) add("Missing configured JSON-LD type", type);
      }
      inspectStructuredData(all, documents, options.configuredJsonLd, options.home === true, base, options.previewOrigin, add);
      inspectProductSnippets(productGraph, target.url, options.productSnippetCheck ?? true, add);
      inspectRichResults(productGraph, base, add);
      const rdfa = await productRdfa(all, tree, target.url).catch(() => {
        add("Review Product snippet eligibility", "RDFa · Could not inspect structured data");
      });
      let hasPublishedProduct = publishedEntities.has("Product");
      for (const [label, data] of [["Microdata", productMicrodata(all, base)], ["RDFa", rdfa]] as const) {
        if (!data) continue;
        for (const type of data.types) schemaTypes.add(type);
        const graph = productJsonLd([data.document], base);
        if (graph.hasProducts) hasPublishedProduct = true;
        const addMarkup = (rule: AuditRule, evidence: string) => add(rule, label + " · " + evidence);
        inspectProductSnippets(graph, target.url, options.productSnippetCheck ?? true, addMarkup);
        inspectRichResults(graph, base, addMarkup);
      }
      const description = normalizedCopy(result.description);
      if (description && [...productNames, ...headings.map(textContent)].some(name => normalizedCopy(name) === description)) {
        add("Description repeats page name", result.description);
      }
      const joined = result.description.match(/(?:^|\s)([a-z]{4,}\.[A-Z][a-z]+(?:['’][a-z]+)?)(?=\s|[,!?:;]|$)/u);
      if (language?.split("-")[0] === "en" && joined) add("Review description sentence spacing", joined[1]);
      const script = localeScript(language);
      const namesToCompare = script && script !== "Latn" ? [...productNames].filter(name =>
        /^[\p{Script=Latin} .’'-]+$/u.test(name) && (name.match(/\p{Ll}{2,}/gu)?.length ?? 0) >= 2) : [];
      const selfCanonical = canonicals.every(canonical => canonical === page.href);
      const googleIndexable = !robots.googleBlocked && selfCanonical;
      result.signals = {
        titleLength: title ? [...textContent(title).trim()].length : 0,
        descriptionLength: [...result.description].length, schemaTypes: [...schemaTypes].sort(),
        followLinks: robots.nofollow ? [] : [...followLinks], responseMs,
        indexable: robots.blocked.size === 0 && selfCanonical, googleIndexable,
      };
      if (options.outsideSitemap && hasPublishedProduct &&
        canonicals.length === 1 && googleIndexable && robots.expired === undefined)
        add("Review product sitemap inclusion", "Indexable Product with a self-referencing canonical outside the configured sitemap");
      const identity = titleIdentity(tags, all);
      const repeated = compareLocalizedTitles(identity, identity, page.href, page.href).repeated;
      if (repeated) add("Repeated site name in title", identity.title);
      const self = declared.filter(link => link.href === page.href && link.hreflang !== "x-default");
      if (declared.length && !self.length) add("Missing hreflang self-reference", page.href);
      const permitted = new Set([page.origin, ...target.alternates.map(link => new URL(link.href).origin)]);
      const languageUrls = new Set<string>();
      const seenLanguages = new Set<string>();
      for (const link of declared) {
        if (seenLanguages.has(link.hreflang) && !target.alternates.some(expected => expected.hreflang.toLowerCase() === link.hreflang))
          add("Language link mismatch", link.hreflang + " · " + link.href);
        seenLanguages.add(link.hreflang);
        if (!URL.canParse(link.href)) { add("Language link mismatch", link.hreflang + " · —"); continue; }
        const url = new URL(link.href);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.pathname.startsWith("/_"))
          add("Language link mismatch", link.hreflang + " · " + url.href);
        else if (!permitted.has(url.origin)) add("Hreflang outside audit scope", link.hreflang + " · " + url.href);
        else if (url.href !== page.href && (!options.previewOrigin || url.origin === page.origin)) languageUrls.add(url.href);
      }
      const urls = [...new Set([...languageUrls, ...internal])];
      for (const href of urls) {
        const link = new URL(href);
        if (link.origin !== page.origin) continue;
        const hasPagePath = !/\.[^/]+$/.test(link.pathname) || /\.html?$/i.test(link.pathname);
        if (hasPagePath && (!link.search || /^\?page=[1-9]\d*$/.test(link.search))) options.discovered?.add(href);
      }
      const canonicalTarget = canonicals.length === 1 ? internalLink(canonicals[0], page.href, page) : undefined;
      const probes = [...new Set(canonicalTarget ? [canonicalTarget, ...urls] : urls)];
      signal.throwIfAborted();
      const linkBudget = AbortSignal.timeout(linkCheckBudgetMs);
      const linkSignal = parentSignal ? AbortSignal.any([parentSignal, linkBudget]) : linkBudget;
      const timedOut = new Set<string>();
      let checked = 0;
      let nextProbe = 0;
      const checkLinks = async () => {
        while (!linkSignal.aborted && nextProbe < probes.length) {
          const href = probes[nextProbe++]!;
          const language = languageUrls.has(href);
          const canonical = href === canonicalTarget;
          let probeSignal = linkSignal;
          try {
            let probe = options.probes?.get(href);
            if (!probe || (probe.status === 200 && ((language && !probe.alternates) || (canonical && probe.googleBlocked === undefined)))) {
              probeSignal = AbortSignal.any([linkSignal, AbortSignal.timeout(linkTargetTimeoutMs)]);
              probe = language || canonical ? await probePage(href, probeSignal, options) : await linkStatus(href, probeSignal, options);
              probeSignal.throwIfAborted();
              if (options.probes && options.probes.size < 10000) options.probes.set(href, probe);
            }
            const evidence = [probe.status, href, probe.location].filter(Boolean).join(" · ");
            if (canonical && probe.status !== 200) add("Canonical target not 200", evidence);
            else if (canonical && probe.googleBlocked) add("Canonical target blocks Google indexing", href + " · Googlebot noindex");
            if (language && probe.status !== 200) add("Hreflang target not 200", evidence);
            else if (language && self.some(source => !probe!.alternates?.some(back => back.href === page.href && back.hreflang === source.hreflang)))
              add("Missing hreflang return link", href);
            if (language && probe.identity) {
              const locale = declared.find(item => item.href === href && item.hreflang !== "x-default")?.hreflang;
              const comparison = compareLocalizedTitles(identity, probe.identity, page.href, href);
              if (!repeated && comparison.repeated && !result.issues.some(f => f.rule === "Repeated site name in title"))
                add("Repeated site name in title", identity.title + " · " + href);
              if (comparison.shared && locale && locale.split("-")[0] !== self[0]?.hreflang.split("-")[0] &&
                  (options.sourceLocale ? options.sourceLocale.toLowerCase() === locale : declared.some(item => item.hreflang === "x-default" && item.href === href)))
                add("Review untranslated page title", identity.title + " · " + probe.identity.title + " · " + href);
            }
            if (language && namesToCompare.length && declared.some(link => link.href === href && link.hreflang !== "x-default" && localeScript(link.hreflang) === "Latn")) {
              for (const name of namesToCompare) {
                if (probe.productNames?.includes(name)) add("Review untranslated product name", name + " · " + href);
              }
            }
            if (internal.has(href) && probe.status >= 400) add("Broken internal link", evidence);
            if (internal.has(href) && isRedirect(probe.status, probe.location)) add("Redirected internal link", evidence);
            checked++;
          } catch (error) {
            parentSignal?.throwIfAborted();
            if (probeSignal.aborted) {
              timedOut.add(href);
              continue;
            }
            checked++;
            if (canonical) add("Cannot verify canonical target", href + " · " + (error instanceof Error ? error.message : String(error)));
            if (language || internal.has(href)) add("Link request failed", href);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, probes.length) }, checkLinks));
      parentSignal?.throwIfAborted();
      if (checked < probes.length) {
        const evidence = [
          `${checked} / ${probes.length}`,
          linkCheckEvidence("Timed out", probes.filter(href => timedOut.has(href))),
          linkCheckEvidence("Not started", probes.slice(nextProbe)),
        ].filter(Boolean).join("\n");
        result.issues.push({ rule: "Link check limit", evidence });
      }
    }
  } catch (error) {
    if (parentSignal?.aborted) throw error;
    add("Request failed", timeout.aborted ? "Timeout" : error instanceof Error ? error.message : "");
  } finally {
    if (hints) await hints;
  }
  if (omitted) result.issues.push({ rule: "Additional findings", evidence: String(omitted) });
  return result;
}

function attrValue(tags: Html.Element[], tag: string, name: string) {
  const el = tags.find(item => item.tagName === tag && attr(item, name));
  return el && attr(el, name);
}
