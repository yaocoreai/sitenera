import { documentEdgeCacheStatus } from "@platform/theme/document-edge-cache.ts";

export function publicDocumentCors(request: Request, url: URL, response: Response, allowedOrigins: readonly string[]) {
  const origin = request.headers.get("origin");
  if (!origin || !allowedOrigins.includes(origin) || request.method !== "GET" ||
    request.headers.get("accept") !== "text/html, application/xhtml+xml" ||
    url.pathname.startsWith("/_") || url.pathname === "/storage" || url.pathname.startsWith("/storage/")) return response;

  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-expose-headers", documentEdgeCacheStatus);
  headers.delete("access-control-allow-credentials");
  headers.append("vary", "Origin");
  headers.set("cache-control", "private, no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
