import { documentTranslationGenerationHeader } from "@platform/http/cache-control.ts";
import { paginationFormat, paginationInput, paginationPath, paginationUrl } from "../http/pagination-url.ts";
import { paginationRoute } from "./pagination-route.ts";
import { hasPageItems, paginatedDocument, type SeoPageContents } from "./pagination.ts";
import { adaptPublicPayload, type PublicPayloadInput } from "./adapt.ts";
import { renderSeoTemplateValue } from "./template.ts";
import { readPublicDocumentCapture } from "./document-capture.ts";
import { sectionListData } from "./use.ts";
import { consentCookieValue, documentPaginationHeader, documentVirtualPaginationHeader, documentConsentModeHeader, documentConsentVaryHeader } from "./document-cache.ts";
import { applyDocumentHeaders, pageHtmlVaries } from "./headers.ts";
import { merchantXml } from "./merchant-xml.ts";
import { manifestBody, sitemapXml } from "./documents.ts";
import { listTranslationMissing, incompleteEntryList, readPublicPage, readStorageAddress } from "./call.ts";
import { consentCacheToken, consentVersion } from "./refs.ts";
import type { ErrorPayload, PagePayload, PublicCacheMode, PublicPayload } from "./payload.ts";

export type VisitorView = Readonly<{
  payload: PagePayload | ErrorPayload;
  headers: Headers;
}>;

export function presentVisitorPayload<T extends PagePayload | ErrorPayload>(payload: T, preview: boolean): T {
  if (!preview || payload.preview === true) return payload;
  return { ...payload, preview: true };
}

export async function loadVisitor(request: Request, locals: unknown, pageContents?: SeoPageContents): Promise<Response | VisitorView> {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const ticket = url.searchParams.get("ticket") ?? undefined;
  const input = { host, origin: url.origin, search: url.search, ...(ticket ? { ticket } : {}) };
  const result = await readPublicPage(locals, { ...input, path: url.pathname }, request);
  if (result instanceof Response) return result;
  if (!pageContents) return renderPayload(request, locals, result);

  const virtual = result.kind === "error" && result.reason === "no-page" ? paginationPath(url.pathname) : undefined;
  const query = url.searchParams.getAll("page");
  if (!virtual && result.kind !== "page") return renderPayload(request, locals, result);
  const requested = virtual?.page ?? (!query.length ? 1 : query.length === 1 && /^[1-9]\d*$/.test(query[0]!) ? Number(query[0]) : 0);
  const validNumber = requested >= 1 && requested <= 10000;
  const base = new URL(url);
  if (virtual) base.pathname = virtual.base;
  const parent = virtual ? await readPublicPage(locals, { ...input, path: base.pathname }, request) : result;
  if (parent instanceof Response) return parent;
  if (parent.kind === "error" && parent.status >= 500) return renderPayload(request, locals, parent);
  if (parent.kind !== "page") return renderPayload(request, locals, result);
  const collection = adaptPublicPayload(parent, url);
  if (collection.kind !== "page") return renderPayload(request, locals, result);
  const renderParent = (cacheMode?: PublicCacheMode) => renderAdaptedPayload(request, locals, parent, collection, cacheMode);
  if (collection.preview) return renderParent();
  const listInput = paginationInput(url, virtual?.base);
  const lists = await pageContents(collection, locals, validNumber ? requested : 1, listInput);
  if (incompleteEntryList(collection)) return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  const renderCollection = async (routeComplete = true) => {
    const seoDocument = await paginatedDocument(collection, url, locals, lists, pageContents);
    const sectionLists = sectionListData(lists);
    const cacheMode = !routeComplete || seoDocument?.incomplete || listTranslationMissing(collection) ? "no-store" : undefined;
    const view = await renderParent(cacheMode);
    if (view instanceof Response || view.payload.kind !== "page") return view;
    return { ...view, payload: { ...view.payload, sectionLists, ...(seoDocument ? { seoDocument } : {}) } };
  };
  const capture = readPublicDocumentCapture(request);
  if (!virtual && !query.length) {
    if (capture?.discoverPagination && !url.search) {
      capture.paginationPages = lists.reduce((last, list) => !list.filtered && hasPageItems(list) && list.pageSize > 0 &&
        typeof list.total === "number" && Number.isSafeInteger(list.total)
        ? Math.max(last, Math.min(10_000, Math.ceil(list.total / list.pageSize))) : last, 1);
    }
    return renderCollection();
  }
  if (!lists.length) return parent === result ? renderParent() : renderPayload(request, locals, result);
  if (!validNumber || (requested > 1 && !lists.some(hasPageItems))) {
    if (virtual) return renderPayload(request, locals, result);
    const missing = await readPublicPage(locals, { ...input, path: base.pathname, reason: "pagination" }, request);
    return missing instanceof Response ? missing : renderPayload(request, locals, missing);
  }
  const format = paginationFormat(parent.seo);
  const route = virtual ? { format, complete: true } : await paginationRoute(base, requested, format, locals);
  const target = paginationUrl(base, requested, route.format);
  if (url.pathname !== target.pathname || url.search !== target.search) {
    return new Response(null, { status: 301, headers: { location: target.pathname + target.search, "cache-control": "no-store" } });
  }
  if (capture?.discoverPagination && requested > 1 && !lists.some(list => list.filtered)) capture.paginationPage = requested;
  const view = await renderCollection(route.complete);
  if (!(view instanceof Response)) {
    if (query.length) view.headers.set(documentPaginationHeader, "1");
    if (virtual && view.payload.kind === "page") view.headers.set(documentVirtualPaginationHeader, "1");
  }
  return view;
}

export async function domainRecoveryBeforeCanonicalPath(request: Request, locals: unknown): Promise<Response | VisitorView | undefined> {
  const url = new URL(request.url);
  const ticket = url.searchParams.get("ticket") ?? undefined;
  const result = await readPublicPage(locals, {
    host: url.hostname.toLowerCase().replace(/\.$/, ""),
    path: url.pathname.replace(/\/{2,}/g, "/") || "/",
    origin: url.origin,
    search: url.search,
    probe: "recovery",
    ...(ticket ? { ticket } : {}),
  }, request);
  if (result instanceof Response) return result;
  if (result.kind !== "redirect" && !("clearSiteCache" in result && result.clearSiteCache)) return undefined;
  return renderPayload(request, locals, result);
}

export async function renderPayload(request: Request, locals: unknown, payload: PublicPayloadInput, cacheOverride?: PublicCacheMode): Promise<Response | VisitorView> {
  return renderAdaptedPayload(request, locals, payload, adaptPublicPayload(payload, new URL(request.url)), cacheOverride);
}

async function renderAdaptedPayload(request: Request, locals: unknown, payload: PublicPayloadInput, document: PublicPayload, cacheOverride?: PublicCacheMode): Promise<Response | VisitorView> {
  const incomplete = incompleteTranslation(payload);
  const adapted = stripTranslationComplete(document);
  const rendered = cacheOverride ? { ...adapted, cache: { mode: cacheOverride, tags: adapted.cache.tags } } : adapted;
  const response = await renderVisitorKind(request, locals, rendered, incomplete);
  if (response instanceof Response) {
    applyDocumentTranslationGeneration(response.headers, payload);
    applyClearSiteCache(response.headers, payload);
    applyRecoveryVary(response.headers, payload);
    return response;
  }
  if (response) {
    applyDocumentTranslationGeneration(response.headers, payload);
    applyClearSiteCache(response.headers, payload);
    applyRecoveryVary(response.headers, payload);
    return response;
  }
  if (!isVisitorDocument(rendered)) throw new Error(`CMS visitor payload ${rendered.kind} was not rendered`);
  const headers = new Headers();
  const tracked = rendered.analytics?.enabled === true;
  const personal = pageHtmlVaries(rendered) || tracked;
  applyDocumentHeaders(headers, headerSource(personal ? { ...rendered, personal: true } : rendered, incomplete));
  applyDocumentTranslationGeneration(headers, payload);
  applyClearSiteCache(headers, payload);
  applyRecoveryVary(headers, payload);
  if (personal) {
    const token = consentCacheToken(consentCookieValue(request), consentVersion(rendered.consent));
    headers.set(documentConsentVaryHeader, token || ".");
  }
  const visitMode = payloadConsentMode(rendered);
  if (visitMode) headers.set(documentConsentModeHeader, visitMode);
  return { payload: rendered, headers };
}

function applyDocumentTranslationGeneration(headers: Headers, payload: PublicPayloadInput) {
  if (!("translationGeneration" in payload)) return;
  const generation = payload.translationGeneration;
  if (generation === null || typeof generation === "string" && /^[a-z0-9-]{1,64}$/i.test(generation)) {
    headers.set(documentTranslationGenerationHeader, generation ?? "");
  }
}

const concealedHeaderNames = [
  "x-cms-document-cache",
  documentTranslationGenerationHeader,
  documentConsentVaryHeader,
  documentConsentModeHeader,
  "cache-tag",
  "surrogate-key",
  "cloudflare-cdn-cache-control",
];

export function themeErrorInput(result: PublicPayload | Response | undefined): PublicPayloadInput {
  if (result && !(result instanceof Response) && result.kind === "error") return result;
  return { kind: "error", status: 404, reason: "no-page", cache: "no-store", consent: false };
}

export function concealDocumentHeaders(headers: Headers) {
  headers.set("cache-control", "no-store");
  for (const name of concealedHeaderNames) headers.delete(name);
}

export function themeErrorRequest(request: Request) {
  const url = new URL(request.url);
  url.search = "";
  return new Request(url);
}

const concealedEditorPaths = new Set(["/_setting_", "/_preview_"]);

export function concealedRequestUrl(url: URL, payload: { kind?: string; preview?: boolean }) {
  if (payload.preview === true || payload.kind !== "error") return url;
  if (!concealedEditorPaths.has(url.pathname) || !url.searchParams.has("ticket")) return url;
  const next = new URL(url.href);
  next.searchParams.delete("ticket");
  return next;
}

export async function loadThemeError(request: Request, locals: unknown): Promise<VisitorView> {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const result = await readPublicPage(locals, {
    host,
    path: url.pathname || "/",
    origin: url.origin,
    search: "",
    reason: "no-page",
  }, request).catch(() => undefined);
  const loaded = await renderPayload(themeErrorRequest(request), locals, themeErrorInput(result), "no-store");
  if (loaded instanceof Response) {
    return {
      payload: { kind: "error", status: 404, reason: "no-page", cache: { mode: "no-store", tags: [] }, consent: false },
      headers: new Headers({ "cache-control": "no-store" }),
    };
  }
  concealDocumentHeaders(loaded.headers);
  return loaded;
}

type PayloadKind = PublicPayload["kind"];

const visitorDocuments = {
  page: true,
  error: true,
  redirect: false,
  robots: false,
  sitemap: false,
  merchant: false,
  manifest: false,
  file: false,
} satisfies Record<PayloadKind, boolean>;

type VisitorResponse = (request: Request, locals: unknown, rendered: PublicPayload, incomplete: boolean) => Promise<Response | VisitorView | undefined>;

const visitorResponses = {
  redirect: async (_request, _locals, rendered, incomplete) => {
    if (rendered.kind !== "redirect") return undefined;
    const location = rendered.route.location ?? "";
    if (/[\u0000-\u001f\u007f]/.test(location)) return new Response(null, { status: 400, statusText: "Bad Request" });
    return documentResponse(null, rendered, { location }, incomplete);
  },
  robots: async (_request, _locals, rendered, incomplete) => rendered.kind === "robots" ? documentResponse(rendered.body, rendered, { "content-type": "text/plain; charset=utf-8" }, incomplete) : undefined,
  sitemap: async (_request, _locals, rendered, incomplete) => rendered.kind === "sitemap" ? documentResponse(rendered.body ?? sitemapXml(rendered.document), rendered, { "content-type": "application/xml; charset=utf-8" }, incomplete) : undefined,
  merchant: async (_request, _locals, rendered, incomplete) => rendered.kind === "merchant" ? documentResponse(merchantXml(rendered.document), rendered, { "content-type": "application/xml; charset=utf-8" }, incomplete) : undefined,
  manifest: async (_request, _locals, rendered, incomplete) => {
    if (rendered.kind !== "manifest") return undefined;
    const origin = rendered.route.baseUrl || "http://localhost";
    const document = renderSeoTemplateValue(rendered.document, rendered, origin);
    return documentResponse(manifestBody(rendered.route.path, rendered.contentType, document), rendered, { "content-type": rendered.contentType }, incomplete);
  },
  file: async (request, locals, rendered, incomplete) => rendered.kind === "file" ? renderFile(request, locals, rendered, incomplete) : undefined,
  page: async () => undefined,
  error: async () => undefined,
} satisfies Record<PayloadKind, VisitorResponse>;

function payloadConsentMode(payload: PublicPayload) {
  if (payload.kind !== "page" && payload.kind !== "error") return undefined;
  const mode = payload.consentVisit?.mode;
  return mode === "opt-in" || mode === "opt-out" || mode === "open" ? mode : undefined;
}

function isVisitorDocument(payload: PublicPayload): payload is PagePayload | ErrorPayload {
  return visitorDocuments[payload.kind];
}

function renderVisitorKind(request: Request, locals: unknown, rendered: PublicPayload, incomplete: boolean) {
  return visitorResponses[rendered.kind](request, locals, rendered, incomplete);
}

async function renderFile(request: Request, locals: unknown, payload: Extract<PublicPayload, { kind: "file" }>, incomplete: boolean): Promise<Response | VisitorView> {
  if (/[\u0000-\u001f\u007f]/.test(payload.contentType)) return new Response(null, { status: 400, statusText: "Bad Request" });
  if (payload.body !== undefined) return documentResponse(payload.body, payload, { "content-type": payload.contentType }, incomplete);
  const stored = payload.read ? await readStorageAddress(locals, payload.read.address) : undefined;
  if (!stored) {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const ticket = url.searchParams.get("ticket") ?? undefined;
    const again = await readPublicPage(locals, {
      host,
      path: payload.route.path || url.pathname || "/",
      origin: url.origin,
      search: url.search,
      ...(ticket ? { ticket } : {}),
      reason: "file",
    }, request).catch(() => undefined);
    if (again && !(again instanceof Response) && again.kind === "error") return renderPayload(request, locals, again);
    const missing = {
      kind: "error" as const,
      status: 404,
      reason: "file",
      cache: payload.cache,
      ...(payload.site ? { site: payload.site, domain: payload.domain, locale: payload.locale, route: payload.route } : {}),
      ...(incomplete ? { translationComplete: false as const } : {}),
    };
    return renderPayload(request, locals, missing);
  }
  const headers = new Headers({ "content-type": payload.contentType });
  applyDocumentHeaders(headers, headerSource(payload, incomplete));
  return new Response(stored.body, { status: payload.status, statusText: visitorStatusText(payload.status), headers });
}

function applyClearSiteCache(headers: Headers, payload: object) {
  if (!("clearSiteCache" in payload) || payload.clearSiteCache !== true) return;
  headers.set("cache-control", "no-store");
  headers.set("x-cms-document-cache", "no-store");
  headers.delete("cloudflare-cdn-cache-control");
  headers.set("clear-site-data", "\"cache\"");
}

function applyRecoveryVary(headers: Headers, payload: object) {
  if (!("varyReferer" in payload) || payload.varyReferer !== true) return;
  const names = (headers.get("vary") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (names.some((name) => name.toLowerCase() === "referer")) return;
  names.push("Referer");
  headers.set("vary", names.join(", "));
}

function incompleteTranslation(payload: object) {
  return "translationComplete" in payload && (payload as { translationComplete?: unknown }).translationComplete === false;
}

function stripTranslationComplete(payload: PublicPayload): PublicPayload {
  if (!("translationComplete" in payload)) return payload;
  const { translationComplete: _ignored, ...rest } = payload as PublicPayload & { translationComplete?: unknown };
  return rest as PublicPayload;
}

function headerSource<T extends object>(payload: T, incomplete: boolean) {
  return incomplete ? { ...payload, translationComplete: false as const } : payload;
}

function documentResponse(body: BodyInit | null, payload: PublicPayload, extra: Record<string, string>, incomplete = false) {
  if (Object.values(extra).some((value) => /[\u0000-\u001f\u007f]/.test(value))) {
    return new Response(null, { status: 400, statusText: "Bad Request" });
  }
  const headers = new Headers(extra);
  applyDocumentHeaders(headers, headerSource(payload, incomplete));
  return new Response(body, { status: payload.status, statusText: visitorStatusText(payload.status), headers });
}

export function visitorStatusText(status: number) {
  if (status === 301) return "Moved Permanently";
  if (status === 302) return "Found";
  if (status === 307) return "Temporary Redirect";
  if (status === 404) return "Not Found";
  if (status === 503) return "Service Unavailable";
  return "OK";
}
