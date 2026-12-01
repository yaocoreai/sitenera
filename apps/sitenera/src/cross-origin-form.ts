const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const formContentTypes = ["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"];

export function isForbiddenCrossOriginForm(
  request: Request,
  url: URL,
  allowedOrigins: readonly string[],
) {
  if (safeMethods.has(request.method)) return false;
  const contentType = request.headers.get("content-type");
  const formLike = contentType !== null && formContentTypes.some((type) => contentType.toLowerCase().includes(type));
  if (contentType && !formLike) return false;

  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) {
    const isTicketedPreviewPost = request.method === "POST" &&
      url.pathname === "/_preview_" &&
      Boolean(url.searchParams.get("ticket")?.trim()) &&
      formLike;
    if (isTicketedPreviewPost && allowedOrigins.includes(origin)) return false;
    return true;
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  return Boolean(fetchSite && fetchSite !== "same-origin" && fetchSite !== "none");
}
