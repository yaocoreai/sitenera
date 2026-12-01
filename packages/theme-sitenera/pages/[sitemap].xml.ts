import type { APIRoute } from "astro";
import { copy, locales, paths, url, type Locale } from "./_site/content";

export function getStaticPaths() {
  return process.env.SITENERA_SITE_URL ? [{ params: { sitemap: "sitemap" } }] : [];
}

export const GET: APIRoute = ({ site }) => {
  if (!site) return new Response(null, { status: 404 });

  const location = (locale: Locale, path: string) => new URL(url(locale, path), site).href;
  const entries = paths.flatMap((path) => {
    const alternates = locales.map((locale) =>
      `<xhtml:link rel="alternate" hreflang="${copy[locale].lang}" href="${location(locale, path)}"/>`);
    alternates.push(`<xhtml:link rel="alternate" hreflang="x-default" href="${location("zh", path)}"/>`);
    return locales.map((locale) =>
      `<url><loc>${location(locale, path)}</loc>${alternates.join("")}</url>`);
  });

  return new Response([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries,
    '</urlset>',
  ].join("\n"), { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
