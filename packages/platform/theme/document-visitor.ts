import { analyticsConsentCookieName, analyticsConsentGranted } from "./analytics-consent.ts";
import { analyticsVisitorCookie, scopedAnalyticsVisitorCookie } from "../http/analytics-visitor-cookie.ts";

export const visitorMetadataLength = 8_000;
export type VisitorCookieState = readonly [enabled: boolean, disabled: boolean, exempt: boolean, version: number];

const visitorCookieMaxAge = 400 * 24 * 60 * 60;

export function issuedVisitorCookie(existing: string | undefined) {
  const [id, firstSeen] = existing?.split(".") ?? [];
  if (id && /^[0-9a-f-]{36}$/i.test(id) && firstSeen) return undefined;
  return `${crypto.randomUUID()}.${new Date().toISOString()}`;
}

export function visitorSetCookie(value: string, secure: boolean) {
  const parts = [`wu_a=${encodeURIComponent(value)}`, "Path=/", `Max-Age=${visitorCookieMaxAge}`, "HttpOnly", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function refusedVisitorSetCookie(
  cookie: string | undefined,
  htmlStart: string,
  secure: boolean,
) {
  return refusedCookieFromState(cookie, visitorCookieState(htmlStart), secure);
}

export function visitorCookieState(htmlStart: string): VisitorCookieState {
  const version = Number(/data-consent-version="(\d+)"/.exec(htmlStart)?.[1] ?? 0);
  return [
    htmlStart.includes('data-analytics-enabled="1"'),
    htmlStart.includes('data-analytics-enabled="0"'),
    htmlStart.includes('data-analytics-consent="exempt"'),
    Number.isInteger(version) && version > 0 ? version : 0,
  ];
}

function refusedCookieFromState(cookie: string | undefined, [, disabled, exempt, version]: VisitorCookieState, secure: boolean,
  visitorCookie: typeof analyticsVisitorCookie | typeof scopedAnalyticsVisitorCookie = analyticsVisitorCookie) {
  if (disabled || analyticsConsentGranted(exempt ? "exempt" : "required", version, cookie)) return undefined;
  const parts = [visitorCookie.name + "=", "Path=" + visitorCookie.path, "Max-Age=0", "Expires=Thu, 01 Jan 1970 00:00:00 GMT", "HttpOnly", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function documentVisitorCookie(request: Request, state: VisitorCookieState, secure: boolean, scoped = false) {
  const consent = readRequestCookie(request, analyticsConsentCookieName);
  const cleared = refusedCookieFromState(consent, state, secure);
  const issued = !scoped && !cleared && state[0]
    ? issuedVisitorCookie(readRequestCookie(request, "wu_a"))
    : undefined;
  return cleared ?? (issued ? visitorSetCookie(issued, secure) : undefined);
}

export function documentVisitorCleanupCookie(request: Request, state: VisitorCookieState, secure: boolean,
  visitorCookie: typeof analyticsVisitorCookie | typeof scopedAnalyticsVisitorCookie = analyticsVisitorCookie) {
  if (!readRequestCookie(request, visitorCookie.name)) return undefined;
  return refusedCookieFromState(readRequestCookie(request, analyticsConsentCookieName), state, secure, visitorCookie);
}

export function refusedScopedVisitorCookie(request: Request, state: VisitorCookieState, secure: boolean) {
  return refusedCookieFromState(readRequestCookie(request, analyticsConsentCookieName), state, secure, scopedAnalyticsVisitorCookie);
}

function readRequestCookie(request: Request, name: string) {
  const raw = new RegExp(`(?:^|;)\\s*${name}=([^;]*)`).exec(request.headers.get("cookie") ?? "")?.[1];
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function visitorStateFromBytes(bytes: Uint8Array): VisitorCookieState {
  return visitorCookieState(new TextDecoder().decode(bytes.subarray(0, visitorMetadataLength * 4)).slice(0, visitorMetadataLength));
}
