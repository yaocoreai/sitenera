export { visitConsentPath } from "@platform/http/visit-consent.ts";
import { consentVisitForMode } from "@platform/http/visit-consent.ts";
import { analyticsVisitorCookie, scopedAnalyticsVisitorCookie } from "@platform/http/analytics-visitor-cookie.ts";
import { documentVisitorCleanupCookie, type VisitorCookieState } from "@platform/theme/document-visitor.ts";
import { consentVisitMode, type ConsentPlace } from "@service/features/cms/consent/visit.ts";

export { consentVisitMode };

export function workersConsentPlace(request: Request) {
  const cf = (request as Request & { cf?: { country?: string; isEUCountry?: boolean | string; regionCode?: string } }).cf;
  return { country: cf?.country, eu: cf?.isEUCountry === true || cf?.isEUCountry === "1", region: cf?.regionCode };
}

export async function visitConsentResponse(request: Request, place: () => ConsentPlace | Promise<ConsentPlace>) {
  const headers = { "cache-control": "private, no-store", "content-type": "application/json" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { ...headers, allow: "GET, HEAD" } });
  }
  if (request.method === "HEAD") return new Response(null, { headers });
  const { country, eu, region } = await place();
  const mode = consentVisitMode(country, eu, region);
  const versionValue = new URL(request.url).searchParams.get("version");
  const version = Number(versionValue);
  const response = Response.json({ mode }, { headers });
  if (versionValue !== null && Number.isSafeInteger(version) && version >= 0) {
    const state: VisitorCookieState = [true, false, consentVisitForMode(mode, version).analytics === "exempt", version];
    for (const scope of [analyticsVisitorCookie, scopedAnalyticsVisitorCookie]) {
      const cookie = documentVisitorCleanupCookie(request, state, true, scope);
      if (cookie) response.headers.append("set-cookie", cookie);
    }
  }
  return response;
}
