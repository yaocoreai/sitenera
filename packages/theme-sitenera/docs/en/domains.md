---
title: Sites, domains, and domain moves
description: Set up serving domains and aliases, choose locale URLs, and verify old links.
---

## Choose where visitors enter

A Sitenera deployment manages one site. That site can use multiple independent domains and aliases. Set the source language, supported locales, and routing mode in Site settings (`/cms/sites`). Then open Domains (`/cms/domains`).

| Goal | Configuration |
| --- | --- |
| Serve several languages from one domain | Use path routing. The domain's default language has no prefix. Other languages use prefixes such as `/ja-jp`. |
| Use a separate domain per market | Use domain routing. Assign a supported language to each independent domain. When domains share a language, the switcher and hreflang use the first independent domain in saved order. |
| Send visitors from an old brand domain to a new one | Make the old domain an alias. During evaluation, use a 302, then select a 301 once the move is permanent. |

Check HTTPS, the homepage, a localized detail page, and the language switcher on the public or test hostnames. With path routing, check for conflicts between locale prefixes and existing sections.

## Test a domain move before making it permanent

1. Verify that the new domain serves the expected pages. Retain DNS and HTTPS access for the old domain.
2. In Domains, configure the old domain as an alias with a 302. Use the path variable to preserve page paths, for example `https://new.example.com/${path}`. A fixed target sends visitors to that single destination.
3. Test an old homepage, a bookmarked detail page, a link with a query string, and both language entry points. Check the redirect destination, canonical URLs, and sitemap.
4. Use a 301 when the move is permanent. Browsers and upstream caches can retain an earlier 301. Use a fresh session when verifying a reversal.

If page paths change too, follow the [migration checklist](/en/docs/migration/#verify-old-urls-and-search-entry-points). For translation and locale verification, see [localization](/en/docs/localization/).
