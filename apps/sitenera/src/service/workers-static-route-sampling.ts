import { documentEdgeCacheStatus } from "@platform/http/cache-control.ts";
import { matchesStaticDocumentAddress, staticDocumentAddress } from "@platform/theme/static-document-address.ts";
import { staticDocumentRouteId, type StaticDocumentFallbackReason } from "./static-document-release.ts";

const sources = new Set(["HIT", "MISS", "MEMORY", "VALIDATED", "FILE"]);
const appCacheStates = new Set(["HIT", "MISS", "STALE"]);
const deliveryModes = new Set(["edge-eligible", "private-static", "loopback"]);

export function sampleWorkersStaticRoute(request: Request, environment: Readonly<Record<string, unknown>>) {
  const value = environment.CLOUDFLARE_STATIC_ROUTE_SAMPLE_RATE;
  const rate = typeof value === "string" && value ? Number(value) : 0;
  if (!(rate > 0 && rate <= 1) || request.method !== "GET" || Math.random() >= rate) return;
  const url = new URL(request.url);
  url.search = "";
  const route = staticDocumentAddress(url.href);
  if (!route || !matchesStaticDocumentAddress(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS, route.href)) return;
  const colo = (request as Request & { cf?: { colo?: string } }).cf?.colo;
  const started = performance.now();
  let reason: StaticDocumentFallbackReason | undefined;
  return {
    noteFallback(value: StaticDocumentFallbackReason): undefined {
      reason = value;
    },
    report(response: Response, delivery: "loopback" | "published" | "application") {
      const source = response.headers.get("x-sitenera-static-document");
      const appCache = response.headers.get(documentEdgeCacheStatus);
      const mode = response.headers.get("x-sitenera-document-delivery");
      const encoding = response.headers.get("content-encoding");
      console.info({
        event: "cms_static_route_delivery",
        routeId: staticDocumentRouteId(route),
        sampleRate: rate,
        ...(colo && /^[A-Z]{3}$/.test(colo) ? { colo } : {}),
        delivery,
        status: response.status,
        durationMs: Math.round(performance.now() - started),
        ...(delivery === "application" ? {
          reason: reason ?? "other",
          ...(appCache && appCacheStates.has(appCache) ? { appCache } : {}),
        } : {
          ...(source && sources.has(source) ? { source } : {}),
          ...(mode && deliveryModes.has(mode) ? { mode } : {}),
          ...(encoding === "br" || encoding === "gzip" || encoding === null ? { encoding: encoding ?? "identity" } : {}),
        }),
      });
      return response;
    },
  };
}
