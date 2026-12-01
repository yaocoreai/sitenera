import { defineMiddleware } from "astro:middleware";
import { withPublicationRead } from "@platform/cache/publication-read.ts";
import { readPublicationCacheRedisUrl } from "@platform/environment/read.ts";
import { isPublishedFilePath } from "@platform/http/sitemap-xml.ts";
import { extractHtmlFragment, fragmentHeader, publicFragmentName } from "@platform/theme/fragment.ts";
import { onRequest as cacheDocuments } from "@platform/theme/middleware.ts";
import { setThemeRequestRuntime } from "@platform/theme/call.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { readNodePublicationRecovery, readNodeServiceRuntime } from "@platform/service/runtime-port.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import { resolveAllowedOrigins } from "@sitenera/service/origins.ts";
import { publicDocumentCors } from "@sitenera/public-document-cors.ts";
import { isForbiddenCrossOriginForm } from "@sitenera/cross-origin-form.ts";
import { isPublicDocumentCapture } from "@platform/theme/document-capture.ts";
import { resolveDocumentVisitor } from "@platform/theme/visitor-place.ts";
import { nodeStaticDocumentStore, nodeStaticDocumentTarget } from "@sitenera/service/node-static-document-runtime.ts";
import { admitNodeDocument } from "@sitenera/service/node-document-admission.ts";
import { serveDocumentRelease, serveStaticPagination, staticDocumentFallbackResponse, staticDocumentRequestAddress } from "@sitenera/service/static-document-release.ts";
import { consentVisitMode, visitConsentPath, visitConsentResponse } from "@sitenera/service/visit-consent.ts";

export const onRequest = defineMiddleware(async (context, next) => {
  const host = readServiceHost(context.locals);
  const { pathname } = context.url;
  if (pathname === visitConsentPath) {
    return visitConsentResponse(context.request, async () => {
      await import("@sitenera/boot.ts");
      return (await resolveDocumentVisitor(context.request, context.locals, context.clientAddress)).place;
    });
  }
  const storageRoute = pathname === "/storage" || pathname.startsWith("/storage/");
  const publicRead = (context.request.method === "GET" || context.request.method === "HEAD") &&
    !storageRoute && !pathname.startsWith("/_") && !context.url.searchParams.has("ticket");
  const nodeRuntime = publicRead && host.deployment !== "workers" && host.mode === "production" &&
    !isRemoteProxyEnabled(host.environment) ? readNodeServiceRuntime() : undefined;
  let staticUnavailable = false;
  if (nodeRuntime && !isPublicDocumentCapture(context.request)) {
    const store = nodeStaticDocumentStore(host.environment.CMS_STATIC_DOCUMENT_DIR);
    const visitorMode = async () => {
      const { place } = await resolveDocumentVisitor(context.request, context.locals, context.clientAddress);
      return consentVisitMode(place.country, place.eu, place.region);
    };
    const target = nodeStaticDocumentTarget(context.request, host.environment);
    const address = staticDocumentRequestAddress(context.request, host.environment.CMS_STATIC_DOCUMENT_CAMPAIGN_URLS === "true");
    const published = (target && await serveDocumentRelease(context.request, target.url, store, visitorMode, undefined,
      target.browserConsent)) ?? await serveStaticPagination(context.request, address, host.environment.CMS_STATIC_DOCUMENT_URLS,
      host.environment.CMS_STATIC_BROWSER_CONSENT_URLS, store, visitorMode);
    if (published && published.status !== 503) return published;
    staticUnavailable = published?.status === 503;
  }
  if (!nodeRuntime) await import("@sitenera/boot.ts");
  const nodeRoute: typeof next = nodeRuntime ? async (rewrite) => {
    setThemeRequestRuntime(context.locals, await nodeRuntime(host));
    return next(rewrite);
  } : next;
  const admit = nodeRuntime && context.request.method === "GET" && !isPublishedFilePath(pathname) && !isPublicDocumentCapture(context.request);
  const handleRoute: typeof next = admit
    ? rewrite => admitNodeDocument(context.request.signal, () => nodeRoute(rewrite))
    : nodeRoute;
  const allowedOrigins = resolveAllowedOrigins(host.environment);
  if (isForbiddenCrossOriginForm(context.request, context.url, allowedOrigins)) {
    return new Response(`Cross-site ${context.request.method} form submissions are forbidden`, { status: 403 });
  }
  if (storageRoute) return handleRoute();
  const renderDocument = () => cacheDocuments(context, handleRoute);
  const publicationUrl = nodeRuntime && !context.request.headers.has("authorization")
    ? readPublicationCacheRedisUrl(host.environment) : undefined;
  const recover = publicationUrl && readNodePublicationRecovery();
  const rendered = await (publicationUrl
    ? withPublicationRead(renderDocument, recover ? () => recover(host, publicationUrl) : undefined)
    : renderDocument());
  const response = staticUnavailable ? staticDocumentFallbackResponse(rendered) : rendered;
  const name = publicFragmentName(context.request.headers.get(fragmentHeader));
  if (!name) return publicDocumentCors(context.request, context.url, response, allowedOrigins);
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || !type.includes("text/html")) return response;
  const html = await response.text();
  const piece = extractHtmlFragment(html, name);
  if (!piece) return new Response(html, { status: response.status, statusText: response.statusText, headers: response.headers });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(piece, { status: response.status, statusText: response.statusText, headers });
});
