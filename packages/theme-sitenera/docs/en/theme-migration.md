---
title: Migrate a Shopify or WordPress theme with AI assistance
description: Pilot a brand content page, move its layout and translations, and estimate the effort to repeat the process.
---

**Conclusion: use this approach for existing brand, company, and editorial pages.** Reuse permitted assets and translations. Map Liquid, PHP, or Elementor page structures to Sitenera layouts, sections, and fields. AI can draft the mapping and component. Unique layouts, dependencies, and review determine the effort. A generalizable migration time has yet to be measured.

## Start with one page and count the repeatable work

Choose an existing About page or news article. Gather the theme source and assets you can reuse, keep desktop and mobile screenshots, and record the old URL, copy, titles, descriptions, and key interactions for both languages. Inventory reusable assets, templates to rewrite, and business dependencies to replace. This guide covers brand content, company websites, and editorial pages. Evaluate products, carts, checkout, customer accounts, and Shopify apps separately.

| Source | Give the assistant | Map it to Sitenera |
| --- | --- | --- |
| Shopify content page | Layout, JSON template, Liquid sections or blocks, active settings, and `locales/*.json` | Site layout, page template, sections with field definitions, and interface strings |
| WordPress classic or block theme | PHP templates or block markup, template parts, rendered pages, and content fields | Page templates, shared sections, and typed content fields |
| Elementor page | Exported template JSON, screenshots, and media | Identify reusable sections first, then map copy and media to each section instance |

[Shopify theme architecture](https://shopify.dev/docs/storefronts/themes/architecture) · [WordPress template files](https://developer.wordpress.org/themes/classic-themes/basics/template-files/) · [Elementor export data structure](https://developers.elementor.com/docs/data-structure/)

## Give the assistant one section with a testable outcome

For example, migrate an image, heading, body, and contact button together. Ask the assistant to identify fields, defaults, responsive behavior, and dependencies from the source. Give it the [Sitenera theme tutorial](/en/docs/theme-development/) and have it draft `setting.ts`, `render.astro`, and one mock instance. If the button uses a plugin or app, record that dependency. If it needs an inquiry form, connect a new form resource through the [CMS type contract](/en/docs/cms-theme/) and test submission.

A prompt to start with:

> Work only on this About section. List its source fields, defaults, mobile structure, and external dependencies. Then draft the fields, render component, and mock using the supplied Sitenera example. Preserve image alt text and link semantics. Declare fields for text editors will change. List mappings the source cannot confirm, and reuse types and components in the workspace.

Use a copy of the Lite demo theme as the trial. Check a narrow viewport, mobile and desktop layouts, missing images, a long title, and the real button destination. Record the time for the first section and the extra time to reuse it elsewhere. Those timings give you a basis for planning the remaining pages.

## Move interface strings and translated content separately

Interface strings include default button labels, section messages, and form feedback. Translated content includes page headings, body copy, alt text, and localized SEO. Shopify locale files can provide interface strings. Use the actual pages or a content export to move body copy and existing translations.

Keep existing translations, then use AI to draft missing text with the project glossary. Review names and links. Check the URL, canonical, hreflang, title, and description per locale. Verify the form confirmation and published static page in that language. Keep existing URLs where possible and add redirects for the ones that must change. [Localization](/en/docs/localization/) · [Domains and redirects](/en/docs/domains/)

## Use the pilot to size the rest

Count templates, unique sections, reusable sections, locales, old URLs, and business dependencies. Estimate implementation of the first section, population of later instances, translation review, and release verification separately. Once a news article and brand page pass their acceptance checks, extend the migration to pages with the same structure. [Performance and hosting costs](/en/docs/comparison/)
