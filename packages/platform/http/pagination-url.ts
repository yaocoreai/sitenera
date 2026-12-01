export type PaginationFormat = "path" | "query";

export function paginationFormat(seo: unknown): PaginationFormat {
  if (!seo || typeof seo !== "object" || !("pagination" in seo)) return "query";
  const value = seo.pagination;
  return value && typeof value === "object" && "urlFormat" in value && value.urlFormat === "path" ? "path" : "query";
}

export function paginationPath(path: string) {
  const match = /^(.*)\/page\/([1-9]\d*)$/.exec(path);
  if (!match) return;
  const page = Number(match[2]);
  if (page > 10000) return;
  return { base: match[1] || "/", page };
}

/** Input is the collection URL, optionally carrying query filters and a fragment. */
export function paginationUrl(base: URL, page: number, format: PaginationFormat) {
  const next = new URL(base);
  if (page > 1 && format === "query") next.searchParams.set("page", String(page));
  else next.searchParams.delete("page");
  if (page > 1 && format === "path") next.pathname = next.pathname.replace(/\/$/, "") + "/page/" + page;
  return next;
}

/** Normalize a virtual path to the same input used by query-based list providers. */
export function paginationInput(url: URL, collectionPath?: string) {
  const match = paginationPath(url.pathname);
  if (!match || match.base !== collectionPath) return url;
  const next = new URL(url);
  next.pathname = match.base;
  next.searchParams.set("page", String(match.page));
  return next;
}
