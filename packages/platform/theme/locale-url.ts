const languageRegionPattern = /^[a-z]{2}-[a-z]{2}$/;

export function publicLocalePath(path: string, locale: string, unprefixedLocale: string) {
  const trimmed = path === "/" ? "/" : path.replace(/\/+$/, "");
  const bare = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const language = locale.toLowerCase();
  if (language === unprefixedLocale.toLowerCase()) return bare;
  return bare === "/" ? `/${language}` : `/${language}${bare}`;
}

export function localeAlternates(input: Readonly<{
  origin: string;
  path: string;
  siteDefault: string;
  unprefixed: string;
  locales: readonly string[];
  blocked?: readonly string[];
}>) {
  const locales = input.locales.map((item) => item.toLowerCase());
  const requestedDefault = input.siteDefault.toLowerCase();
  const unprefixed = input.unprefixed.toLowerCase();
  const siteDefault = locales.includes(requestedDefault)
    ? requestedDefault
    : locales.includes(unprefixed)
      ? unprefixed
      : locales[0] ?? requestedDefault;
  const hrefFor = (locale: string) => `${input.origin}${publicLocalePath(input.path, locale, unprefixed)}`;
  return [
    ...locales.map((item) => ({ hreflang: hreflangCode(item), href: hrefFor(item) })),
    { hreflang: "x-default", href: hrefFor(siteDefault) },
  ];
}

export function hostLocaleAlternates(input: Readonly<{
  protocol: "http:" | "https:";
  path: string;
  siteDefault: string;
  locales: readonly string[];
  hosts: readonly Readonly<{ locale: string; host: string }>[];
  blocked?: readonly string[];
}>) {
  const locales = input.locales.map((item) => item.toLowerCase());
  const blocked = new Set((input.blocked ?? []).map((item) => item.toLowerCase()));
  const hosts = new Map<string, string>();
  for (const item of input.hosts) {
    const locale = item.locale.trim().toLowerCase();
    const host = item.host.trim().toLowerCase().replace(/\.$/, "");
    if (!locale || !host || hosts.has(locale)) continue;
    hosts.set(locale, host);
  }
  const published = locales.filter((locale) => hosts.has(locale) && !blocked.has(locale));
  if (!published.length) return [];
  const requestedDefault = input.siteDefault.toLowerCase();
  const siteDefault = published.includes(requestedDefault) ? requestedDefault : published[0] ?? requestedDefault;
  const hrefFor = (locale: string) => {
    const host = hosts.get(locale);
    if (!host) return undefined;
    return `${input.protocol}//${host}${publicLocalePath(input.path, locale, locale)}`;
  };
  const fallback = hrefFor(siteDefault);
  return [
    ...published.flatMap((locale) => {
      const href = hrefFor(locale);
      return href ? [{ hreflang: hreflangCode(locale), href }] : [];
    }),
    ...(fallback ? [{ hreflang: "x-default", href: fallback }] : []),
  ];
}

function hreflangCode(locale: string) {
  const value = locale.toLowerCase();
  if (!languageRegionPattern.test(value)) return value;
  const language = value.slice(0, 2);
  const region = value.slice(3);
  return `${language}-${region.toUpperCase()}`;
}

