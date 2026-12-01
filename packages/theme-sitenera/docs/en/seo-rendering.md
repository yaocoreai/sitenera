---
title: Page SEO, canonical URLs, and sitemaps
description: Find the effective SEO rule and distinguish an available page, an indexable page, and a sitemap entry.
---

**A page SEO rule takes precedence over the module and site rules.** The effective layer replaces the previous rule as a unit. Locale-level search copy can provide input to that rule. To confirm what readers and crawlers receive, inspect the public response's title, canonical URL, and robots directives.

## Locate the SEO input for an article

| Desired change | Source |
| --- | --- |
| Title structure for a news module | Module SEO rule |
| One article needs its own rule | Page SEO rule |
| Search title or description for one language | Locale SEO copy, read by the effective rule |
| No valid title from the rule | Render fallback through entry title, site title, and theme name |

Rendering starts in `packages/platform/theme/seo.ts`. The Admin SEO workspace at `/cms/seo` can report a rule, its URL, and its finding. For the rest of the render path, see [page data and templates](/en/docs/theme-rendering/).

## Why an available URL might be absent from the sitemap

Availability, permission to index, and sitemap inclusion have separate checks. Page-level `noindex` applies to every locale of that page. Locale-level `noindex` applies to its language only. Sitemap and alternate links use indexable versions. If the domain's unprefixed language is unindexable, the page is excluded from its sitemap. Disabled modules, entries, or pages are unavailable and excluded.

Check the canonical URL against the domain and locale routing. A site file at `robots.txt` takes precedence over the SEO configuration. To diagnose a missing story, check public availability first, then page and locale indexing settings, then the sitemap on the intended hostname.

## Titles and URLs for page two of a list

The site can use `/news?page=2` or `/news/page/2`. Page one uses `/news` in both modes. If an existing page occupies the pagination path, the list keeps the query URL. A pagination title can use `{{ pagination.number }}`, and the render contract can also provide the section heading or first item title.

Tests cover reading locale SEO and noindex, sharing one sitemap scan across the index and module files, and auditing canonical targets and alternate links. These establish the CMS output and audit behavior. Search platform indexing remains a separate observation. [SEO and search performance](/en/docs/growth/) · [Localization](/en/docs/localization/)
