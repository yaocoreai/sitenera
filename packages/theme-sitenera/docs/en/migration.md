---
title: Evaluate a move from WordPress
description: Test representative pages, old URLs, translations, inquiries, and delivery before switching.
---

## Pilot a representative set of pages

Rebuild the homepage, an organic-search landing page, a product detail page, and a secondary-language version on a test hostname. Keep the original site available for comparison. Record the current URL, main image, title, locale, form, and main traffic source for each sample.

| Existing content or dependency | What to verify in Sitenera |
| --- | --- |
| Pages, posts, product fields, and categories | Use pages for public URLs and module entries for structured content. Map the fields you need before choosing a theme template. |
| Blocks, shortcodes, and page-builder components | Rebuild a sample using layouts, templates, and sections. Check navigation, images, and forms on mobile. |
| Translated pages and cross-language relationships | Configure locale routing with the [localization guide](/en/docs/localization/). Verify old and new URLs and test the language switcher. |
| Media library, downloads, and alt text | Check public images, file downloads, and image alt text. Include any old media URLs you need to preserve. |
| Forms, email notifications, and conversion tracking | Rebuild the entry points using the [inquiries guide](/en/docs/inquiries/). Submit test details and verify both the saved record and notification. |
| Shopping, sign-in, or plugin automation | List each required behavior and test the corresponding application or integration. Treat catalog presentation and transaction workflows as separate checks. |

Start with a field-by-field mapping and a small rebuild. For bulk imports, determine what your source exports, which relationships you can preserve, and how to rerun or verify the import.

## Verify old URLs and search entry points

1. List old URLs with visits or external links. Preserve paths where feasible. Map changed URLs to the intended new page and test the final destination.
2. Compare indexing controls, canonical URLs, titles, descriptions, sitemaps, and language equivalents for the selected pages.
3. Check navigation, content, and a sample of messages containing old links. The [search performance guide](/en/docs/growth/) covers the SEO checks.

## Decide whether to switch

Measure representative pages with the same client and network conditions using the [performance guide](/en/docs/delivery/). Record the content, request conditions, and cache state for both environments. Before switching, identify the domain owner, keep database and media backups, and document how you would restore the original site. After switching, retest the homepage, search landing pages, language switching, and one test inquiry.

To reuse a page design, see [theme migration with AI](/en/docs/theme-migration/). For latency, caching, and monthly fees, see the [performance and cost comparison](/en/docs/comparison/).
