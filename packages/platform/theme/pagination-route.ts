import { paginationUrl, type PaginationFormat } from "../http/pagination-url.ts";
import { publicPageUnavailable, readPublicPage } from "./call.ts";
import { rememberRequest } from "./request-memo.ts";

export async function paginationRoute(base: URL, page: number, format: PaginationFormat, locals: unknown): Promise<{ format: PaginationFormat; complete: boolean }> {
  if (format !== "path" || page === 1) return { format, complete: true };
  const path = paginationUrl(base, page, format).pathname;
  return rememberRequest(locals, "pagination-route:" + base.origin + path, async () => {
    const result = await readPublicPage(locals, { host: base.hostname, origin: base.origin, path, search: "", probe: "pagination" });
    const complete = !publicPageUnavailable(result);
    const available = complete && !(result instanceof Response) && result.kind === "error" && result.reason === "no-page";
    return { format: available ? "path" : "query", complete };
  });
}

export async function paginationRouteFormat(base: URL, page: number, format: PaginationFormat, locals: unknown) {
  return (await paginationRoute(base, page, format, locals)).format;
}
