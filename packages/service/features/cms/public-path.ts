import { CmsValidationError } from "./shared.ts";

const localeSegment = /^[a-z]{2}-[a-z]{2}$/;
const siteOrigin = "https://local.cms.invalid";
const literalPublicPathPattern = /^\/(?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:\/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)*(?:\.[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)?)?$/;

export function isLiteralPublicPath(path: string) {
  return literalPublicPathPattern.test(path);
}

export function hasHeaderBreak(value: string) {
  return /[\u0000-\u001f\u007f]/.test(value);
}

export function isSameSitePath(path: string) {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  try {
    return new URL(path, siteOrigin).origin === siteOrigin;
  } catch {
    return false;
  }
}

const enabledLocaleSegment = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

export function assertPublicRouteSegment(path: string, field = "routeKey") {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (normalized === "/") return;
  const first = (normalized.split("/").filter(Boolean)[0] ?? "").toLowerCase();
  if (first.length < 3 || localeSegment.test(first)) throw new CmsValidationError(`Invalid ${field}`);
}

export function assertEnabledLocaleSegment(path: string, supportedLocales: readonly string[], field = "routeKey") {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (normalized === "/") return;
  const first = (normalized.split("/").filter(Boolean)[0] ?? "").toLowerCase();
  if (first.length < 3 || localeSegment.test(first) || !enabledLocaleSegment.test(first)) return;
  if (supportedLocales.some((item) => item.trim().toLowerCase() === first)) throw new CmsValidationError(`Invalid ${field}`);
}

export function joinRoutePath(prefix: string, routeKey: string) {
  const path = routeKey === "/" ? prefix || "/" : `${prefix}${routeKey}`;
  const rooted = (path.startsWith("/") ? path : `/${path}`).replace(/\/{2,}/g, "/");
  const canonical = rooted.length > 1 && rooted.endsWith("/") ? rooted.slice(0, -1) : rooted;
  if (canonical.length > 512) throw new CmsValidationError("Invalid routeKey");
  return canonical;
}

export function publicRoutePathSql(prefixSql: string, keySql: string) {
  const combined = `case when ${keySql}='/' then case when ${prefixSql}='' then '/' else ${prefixSql} end else ${prefixSql} || ${keySql} end`;
  const rooted = `case when (${combined}) like '/%' then (${combined}) else '/' || (${combined}) end`;
  let collapsed = `(${rooted})`;
  for (let count = 0; count < 8; count += 1) collapsed = `replace(${collapsed},'//','/')`;
  return `case when length(${collapsed})>1 and substr(${collapsed},-1)='/' then substr(${collapsed},1,length(${collapsed})-1) else ${collapsed} end`;
}
