import { applyDocumentHeaders } from "./headers.ts";

const siteOrigin = "https://local.cms.invalid";

export function visitorRequestPath(request: Request) {
  return new URL(request.url).pathname || "/";
}

export function visitorSlashRedirect(request: Request): Response | undefined {
  return redirectForVisitorPath(visitorRequestPath(request), new URL(request.url).search);
}

export function redirectForVisitorPath(pathname: string, search: string): Response | undefined {
  const canonical = canonicalVisitorPath(pathname);
  if (!canonical || !isSameSitePath(canonical)) return rejected();
  if (canonical === pathname) return undefined;
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (hasHeaderBreak(query)) return rejected();
  const location = query ? `${canonical}?${query}` : canonical;
  if (hasHeaderBreak(location)) return rejected();
  const headers = new Headers({ location });
  applyDocumentHeaders(headers, { cache: query ? "no-store" : "public", translationComplete: true });
  headers.set("vary", "Referer");
  return new Response(null, { status: 301, statusText: "Moved Permanently", headers });
}

function rejected() {
  return new Response(null, { status: 400, statusText: "Bad Request" });
}

function canonicalVisitorPath(path: string) {
  if (!path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#") || hasHeaderBreak(path)) return undefined;
  const collapsed = path.replace(/\/{2,}/g, "/").toLowerCase();
  if (collapsed.length > 1 && collapsed.endsWith("/")) return collapsed.slice(0, -1);
  return collapsed;
}

function isSameSitePath(path: string) {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  try {
    return new URL(path, siteOrigin).origin === siteOrigin;
  } catch {
    return false;
  }
}

function hasHeaderBreak(value: string) {
  return /[\u0000-\u001f\u007f]/.test(value);
}
