import type { PagePayload } from "../payload.ts";
import { pageSeoHead, seoHead, type PreparedSeoPayload } from "../seo.ts";
import { splitFaqJsonLd } from "./json-ld.ts";

export function prepareFaqPage(payload: PagePayload) {
  const documentUrl = payload.route.requestUrl || payload.route.url;
  const seo = pageSeoHead(payload) ?? seoHead(payload);
  const { head, body } = splitFaqJsonLd(seo.jsonLd, documentUrl);
  const seoPayload: PreparedSeoPayload = { ...payload, preparedSeoHead: { ...seo, jsonLd: head } };
  return { seoPayload, jsonLd: { manualBlocks: body, documentUrl } };
}
