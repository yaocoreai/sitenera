export function isPublishedFilePath(path: string) {
  return path === "/robots.txt" || path === "/sitemap.xml" || /^\/sitemap-[a-z0-9.-]+\.xml$/.test(path);
}

type SitemapXmlDocument =
  | Readonly<{ type: "index"; urls: readonly string[] }>
  | Readonly<{ type: "urlset"; urls: readonly Readonly<{
      loc: string; lastmod?: string; alternates: readonly Readonly<{ hreflang: string; href: string }>[];
    }>[] }>;

export function sitemapXml(document: SitemapXmlDocument): string {
  if (document.type === "index") {
    const items = document.urls.map((url) => `<sitemap><loc>${escapeXml(url)}</loc></sitemap>`).join("");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</sitemapindex>\n`;
  }
  const items = document.urls.map((url) => {
    const links = url.alternates.map((item) => `<xhtml:link rel="alternate" hreflang="${escapeXml(item.hreflang)}" href="${escapeXml(item.href)}"/>`).join("");
    const lastmod = url.lastmod ? `<lastmod>${escapeXml(url.lastmod)}</lastmod>` : "";
    return `<url><loc>${escapeXml(url.loc)}</loc>${lastmod}${links}</url>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${items}</urlset>\n`;
}

function escapeXml(value: string) {
  return (typeof value === "string" ? value : "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
