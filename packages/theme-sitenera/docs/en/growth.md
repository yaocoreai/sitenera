---
title: SEO, search performance, and site analytics
description: Diagnose a drop in one section by checking discovery, landing pages, and what visitors do next.
---

On Monday you notice fewer search visits to your news section. Start by writing down the section and locale affected, such as company news on the Japanese site. Check the search provider, the public pages, and on-site activity in that order. Each is evidence about a different part of the visit.

## Find where the search drop occurred

1. Open Search Performance (`/cms/search-performance`). In settings, connect Google Search Console or Bing Webmaster Tools with the appropriate site property. After syncing, confirm the property and last available date.
2. Compare two periods of equal length with available data. Check whether impressions dropped or whether click-through fell while impressions remained steady. Identify the affected queries, landing pages, and languages.
3. Choose one or two public URLs with the largest impact and inspect them below. If only one period has complete data, record the coverage gap and repeat the comparison after synchronization.

Search data follows each provider's reporting window. Keyword rank tracking is a separate observation. For a meaningful comparison, keep the search engine, hostname, language, and date range consistent across runs.

## Inspect the affected public pages

- Open each URL as a visitor. Record the HTTP status, any redirect, the final destination, and the language. If a path changed, check the rule in Redirects (`/cms/redirects`) and verify that the old URL reaches the intended page.
- Use SEO (`/cms/seo`) to inspect page titles, descriptions, and indexing settings. Compare them with public canonical URLs, language alternates, `/robots.txt`, and `/sitemap.xml`.
- From a module's page list, use **Check page SEO** for the eligible language versions of one page. Use the SEO audit view to start a site-wide scan when several pages are affected. Check the result status, rule, and scope before making changes.

Public availability, sitemap inclusion, and indexing permission are separate checks. An audit reports what it can observe now. Use release records, domain changes, or historical search data to establish when a problem began.

## See what happens after visitors arrive

Open Site Analytics (`/cms/analytics`). Compare acquisition, pages, engagement, and goals with matching date ranges and reporting timezones. If search clicks hold steady but the landing page gets fewer inquiries, check the contact entry point on a phone. Then send a labeled test inquiry and verify the saved record using the [inquiries guide](/en/docs/inquiries/).

| What you observe | Evidence to check next |
| --- | --- |
| Fewer search impressions | Affected queries and pages, then their index settings, canonical URLs, and locale alternatives |
| Similar impressions with fewer clicks | Whether landing-page titles, descriptions, and locale match the queries |
| Similar visits with fewer inquiries | The public contact entry point, actual submissions, conversion reports, and collection coverage |
| Site traffic changed while search data stayed steady | Date boundaries, reporting timezone, consent settings, and synchronization coverage |

Consent, sampling, and retention can affect reported traffic. Write down one hypothesis to test, make a targeted change, then measure the same URLs and locales with the same settings. If the issue concerns caching or page delivery, continue to [static delivery and performance](/en/docs/delivery/).

If two visits behave differently, use the [visitor consent guide](/en/docs/consent/) to compare the collection paths after accepting and declining.

For title precedence, canonical URLs, and sitemap behavior, see [page SEO and sitemaps](/en/docs/seo-rendering/).
