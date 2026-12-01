export { paginationFormat, paginationInput, paginationUrl, type PaginationFormat } from "../http/pagination-url.ts";
import { paginationInput } from "../http/pagination-url.ts";
import type { PagePayload } from "./payload.ts";

export function sectionPaginationInput(url: URL, payload: PagePayload) {
  const canonical = payload.route.canonical && new URL(payload.route.canonical).pathname;
  return paginationInput(url, canonical || payload.route.path);
}
