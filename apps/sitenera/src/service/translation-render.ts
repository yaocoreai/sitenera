import type { Database } from "@platform/capability/contracts.ts";
import { prepareDocumentArchive } from "@platform/theme/document-archive-preparation.ts";
import { withPublicDocumentCapture } from "@platform/theme/document-capture.ts";
import { publishWorkersTranslationRelease } from "./translation-publication.ts";
import { consentCountries, renderWorkersPublicPage } from "./public-render.ts";
import { staticDocumentConfigured } from "./static-document-release.ts";

export async function prepareWorkersTranslationRelease(
  environment: Readonly<Record<string, unknown>>, database: Database,
  candidate: Readonly<{ locale: string; generation: string }>, addresses: readonly string[], signal: AbortSignal,
) {
  for (const address of addresses) {
    signal.throwIfAborted();
    const documentCandidate = Object.freeze({ ...candidate });
    const url = new URL(address);
    if (staticDocumentConfigured(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS, url) &&
        staticDocumentConfigured(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, url)) {
      const ready = await withPublicDocumentCapture(url, () => prepareDocumentArchive(address, documentCandidate, request =>
        renderWorkersPublicPage(environment, request, "DE", { signal })), true);
      if (ready) continue;
    }
    for (const country of consentCountries) {
      signal.throwIfAborted();
      const ready = await prepareDocumentArchive(address, documentCandidate, request =>
        renderWorkersPublicPage(environment, request, country, { signal }));
      if (!ready) throw new Error(`Translation release HTML was not prepared for ${address} (${country})`);
    }
  }
  signal.throwIfAborted();
  return publishWorkersTranslationRelease(environment, database, candidate.locale, candidate.generation);
}
