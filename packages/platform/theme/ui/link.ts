import type { ErrorPayload, PagePayload } from "@platform/theme/payload.ts";
import { asRecord, httpsAddress, localeHref, publicHref, readString, sameSitePath } from "@platform/theme/refs.ts";
import { withPreviewTicket } from "@platform/theme/preview-ticket.ts";

export function documentLanguage(locale: string | Readonly<{ code?: string; og?: string }> | undefined): string {
  const code = (typeof locale === "string" ? locale : locale?.code ?? "").trim().toLowerCase();
  const match = /^([a-z]{2})-([a-z]{2})$/.exec(code);
  if (match?.[1] && match[2]) return `${match[1]}-${match[2].toUpperCase()}`;
  if (/^[a-z]{2}$/.test(code)) return code;
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code)) return code;
  const og = typeof locale === "object" ? (locale.og ?? "").trim() : "";
  const ogMatch = /^([A-Za-z]{2})_([A-Za-z]{2})$/.exec(og);
  if (ogMatch?.[1] && ogMatch[2]) return `${ogMatch[1].toLowerCase()}-${ogMatch[2].toUpperCase()}`;
  return "en";
}

export function marksCurrentPage(href: string, routePath: string, payload?: PagePayload | ErrorPayload) {
  if (!sameSitePath(href)) return false;
  return localeHref(contentPath(href), payload) === localeHref(contentPath(routePath), payload);
}

export function contentPath(pathname: string) {
  const split = pathname.search(/[?#]/);
  const suffix = split === -1 ? "" : pathname.slice(split);
  const path = (split === -1 ? pathname : pathname.slice(0, split)).replace(/\/+$/, "") || "/";
  return `${path}${suffix}`;
}

export function siteHref(payload: PagePayload | ErrorPayload, value: string) {
  const raw = value.trim();
  if (!raw) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) return localeHref(contentPath(raw), payload);
  return publicHref(raw) || httpsAddress(raw);
}

export function openHref(payload: PagePayload | ErrorPayload, value: unknown, pageUrl = "") {
  const href = plainHref(payload, value);
  return pageUrl ? withPreviewTicket(href, payload.previewTicket ?? "", pageUrl) : href;
}

function plainHref(payload: PagePayload | ErrorPayload, value: unknown) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) return "";
  if (/^#[A-Za-z][A-Za-z0-9_-]*$/.test(raw)) return raw;
  if (/^(mailto|tel):/i.test(raw)) return raw;
  return siteHref(payload, raw);
}

type LocaleSwitch = Readonly<{
  locale?: string | Readonly<{ code?: string }>;
  site?: Readonly<{
    defaultLocale?: string;
    supportedLocales?: readonly string[];
    localeRouting?: any;
    localeHosts?: readonly Readonly<{ locale: string; host: string }>[];
  }>;
  domain?: Readonly<{ defaultLocale?: string | null }>;
  origin?: string;
}>;

export function otherLocale(payload: LocaleSwitch) {
  const supported = [...new Set((payload.site?.supportedLocales ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean))];
  if (supported.length < 2) return "";
  const code = (typeof payload.locale === "string" ? payload.locale : payload.locale?.code ?? "").trim().toLowerCase();
  if (!supported.includes(code)) return "";
  const group = code.startsWith("zh") ? "zh" : "en";
  return supported.find((item) => (item.startsWith("zh") ? "zh" : "en") !== group) ?? supported.find((item) => item !== code) ?? "";
}

export function localeSwitchLabel(configured: string, currentCode: string, targetCode: string) {
  const target = targetCode.trim().toLowerCase();
  if (!target) return configured;
  const text = configured.trim().toLowerCase().replaceAll("_", "-");
  const current = currentCode.trim().toLowerCase();
  const namesCurrent = text === current || text === current.split("-")[0];
  return namesCurrent ? documentLanguage(target) : configured;
}

function publishingHost(payload: LocaleSwitch) {
  const origin = payload.origin?.trim() ?? "";
  if (!origin) return true;
  let hostname = "";
  try {
    hostname = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return true;
  }
  const hosts = payload.site?.localeHosts ?? [];
  return hosts.some((item) => item.host.trim().toLowerCase().replace(/\.$/, "") === hostname);
}

export function switchLocaleHref(payload: LocaleSwitch, path: string, targetLocale?: string) {
  const supported = [...new Set((payload.site?.supportedLocales ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean))];
  const other = targetLocale === undefined ? otherLocale(payload) : targetLocale.trim().toLowerCase();
  if (targetLocale !== undefined && !supported.includes(other)) return "";
  if (payload.site?.supportedLocales && !other) return "";
  if (!other) return contentPath(path.startsWith("/") ? path : `/${path}`);
  const domainDefault = payload.domain?.defaultLocale?.trim().toLowerCase() ?? "";
  const siteDefault = payload.site?.defaultLocale?.trim().toLowerCase() ?? "";
  const unprefixed = domainDefault && supported.includes(domainDefault) ? domainDefault : siteDefault;
  if (payload.site?.localeRouting === "host" && publishingHost(payload)) {
    const host = payload.site.localeHosts?.find((item) => item.locale.trim().toLowerCase() === other)?.host.trim().toLowerCase();
    if (!host) return "";
    const protocol = payload.origin?.startsWith("http://") ? "http:" : "https:";
    const raw = path.startsWith("/") ? path : `/${path}`;
    const split = raw.search(/[?#]/);
    const suffix = split === -1 ? "" : raw.slice(split);
    const bare = (split === -1 ? raw : raw.slice(0, split)).replace(/\/+$/, "") || "/";
    return `${protocol}//${host}${bare}${suffix}`;
  }
  const normalized = contentPath(path.startsWith("/") ? path : `/${path}`);
  const split = normalized.search(/[?#]/);
  const suffix = split === -1 ? "" : normalized.slice(split);
  const bare = split === -1 ? normalized : normalized.slice(0, split);
  if (other === unprefixed) return `${bare}${suffix}`;
  return `${bare === "/" ? `/${other}` : `/${other}${bare}`}${suffix}`;
}

/** Alt for an image inside a link that already shows `visible` text. An exact repeat is omitted so that text is not the anchor twice. `fallback` is used only when the link would otherwise have no text. */
export function linkImageAlt(alt: string, visible: readonly string[], fallback = "") {
  const text = alt.trim();
  const shown = visible.map((item) => item.trim()).filter(Boolean);
  if (text && !shown.includes(text)) return text;
  if (shown.length > 0) return "";
  return fallback.trim();
}

export function linkField(value: unknown) {
  const row = asRecord(value);
  return { href: readString(row?.href), label: readString(row?.label) };
}
