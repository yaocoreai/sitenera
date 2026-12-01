# Public page warm-up

Use `/cms/warm` for the current site. Start all languages or choose one from the language menu. The table lists published addresses by language. While a run is active, use Stop to cancel outstanding requests and keep the results so far. The browser downloads each public HTML document directly. Results show HTTP status, document download time, and edge cache status when available.

Use the page entries menu for one or more selected pages. In the theme editor, open Page warm-up from the publishing sidebar. Its Clear cache action affects the current page's published language versions. The site's Clear cache action affects the whole site's public documents.

- GET /_/admin/cms-seo-audit/warm-targets lists published addresses and their locales. Filter by page ID or locale as needed.
- POST /_/admin/cms-seo-audit/clear-page-warm-cache requires the current page ID and clears that page's public document cache. POST /_/admin/cms-seo-audit/clear-warm-cache clears the site's public document cache.
- Both clear operations report whether Cloudflare was cleared. Warm-up starts separately from clearing.
