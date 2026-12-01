import type { ErrorPayload, PagePayload } from "./payload.ts";
import { readPublicDocumentCapture } from "./document-capture.ts";
import { consentVersion } from "./refs.ts";
import { themePreviewAttributes } from "./surface.ts";

export function documentRootAttributes(payload: PagePayload | ErrorPayload, request?: Request, _locals?: unknown) {
  const analytics = payload.analytics;
  const entryId = payload.kind === "page" && payload.entry.id ? payload.entry.id : undefined;
  const browserConsent = request && readPublicDocumentCapture(request)?.browserConsentRendered;
  return {
    ...themePreviewAttributes(request ? new URL(request.url) : undefined, payload),
    ...(analytics ? {
      "data-analytics-enabled": analytics.enabled ? "1" : "0",
      "data-analytics-consent": browserConsent ? undefined : payload.consentVisit?.analytics,
    } : {}),
    ...((analytics || browserConsent) ? { "data-consent-version": consentVersion(payload.consent) } : {}),
    ...(browserConsent ? { "data-cms-consent-delivery": "browser" } : {}),
    ...(entryId ? { "data-analytics-entry": entryId } : {}),
  };
}
