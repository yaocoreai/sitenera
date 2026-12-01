# CMS SEO

## Description

`cms-seo` manages SEO recipes for the site, page modules, and pages, as well as search text, share images, and indexing settings by language. See [CMS Payload](cms-payload.md) for public-page, sitemap, and robots resolution.

## How It Works

The site recipe is stored in configuration `cms.site.seo`; module, page, and language data are stored in `cms_seo_modules`, `cms_seo_pages`, and `cms_seo_locales`. Page recipes take precedence over module recipes, which take precedence over the site recipe; a populated layer replaces the previous recipe as a whole. Page-language fields participate in template evaluation but do not directly rewrite the recipe.

Page-level `noindex` affects the whole page; language-level `noindex` affects only that language. Sitemaps and hreflang are generated for indexable languages. A sitemap also requires the domain's unprefixed language to be indexable, or the entire page is excluded. `/robots.txt` uses a site file first, otherwise the site SEO configuration. A disabled module, entry, or page is inaccessible and excluded from the sitemap.

Saving a new non-default language registers background generation in the same transaction for existing pages missing a search title or description. Generation fills missing fields individually and preserves saved text, page content, and page slots. Target-language SEO generation uses saved source-language titles and descriptions as translation input. Similar pages provide comparison material for distinguishing titles and descriptions. Removing a language schedules delayed cleanup of the matching `cms_seo_locales` and `cms_page_locales` rows; restoring it during the retention period reuses those rows. Manual generation returns candidate text that must still be saved by Admin.

Neighboring pages provide context for distinguishing the copy.

### List pagination

The optional site SEO recipe property `pagination` holds source-language `title` and `description` templates. Both use `{{ pagination.number }}` and may reference the section heading `{{ pagination.heading }}` and first nonempty item title `{{ pagination.firstItemTitle }}`. Edit the source under Site → SEO → Settings → Pagination. Open Translations to edit `cms.seo.pagination` in the site translation group. A missing current translation falls back to the source. This site recipe applies even when the section has its own module or page SEO recipe.

The Pagination tab also sets the site-wide URL format. With the default `query` format, page two is `/blog?page=2`. With `path`, it is `/blog/page/2`. The first page uses `/blog` in both formats. Platform collects the current list results from the theme sections’ `pagination.ts` providers to validate virtual routes. Existing CMS routes take precedence. If one occupies a pagination path, its list page keeps the query URL. Return one list block per rendered list, including empty blocks, and set `filtered: true` on filtered results. Return an empty array for a page without lists. A subsequent page with no matching items returns 404. A fixed product selection remains visible on valid paginated pages, and its items are included in `ItemList`.

A page or module SEO recipe can include the string `{{ list.itemList }}` in its `jsonLd` array or within `@graph`. The variable is prepared from the render payload, and the recipe controls whether to emit it. The theme supplies the ordered IDs, visible titles and detail links for the current page. The category navigation count uses the first prepared category list in the same template order. Platform resolves absolute URLs and emits one numbered ListItem per linked item. Numbering starts at one on each page. An empty list omits the block.

Mark the rendered list container with `data-seo-list`, including when empty. Mark each card with `data-seo-item`, its visible title with `data-seo-name`, and its detail anchor with `data-seo-link`. The audit compares DOM order with JSON-LD and reports missing verification markup. CMS locale routing identifies homepages. The audit checks the effective recipe, Organization count, name, url, @id and logo. A brand element can declare the localized site name in `data-seo-brand` and contain the logo image.

Before Astro renders, Platform adds the current list results, pagination template variables, and verified links to the render payload. Valid subsequent pages can use the pagination copy and retain reciprocal same-number alternates with equivalent lists. Both path and host locale routing use this contract. Pagination responses bypass the document cache when a pagination path or an alternate language list cannot be verified due to a temporary failure.

A recipe can declare a `BreadcrumbList` at the top level of `jsonLd`, in an `@graph` node, or under a `breadcrumb` property. When `itemListElement` is omitted, SEO shares the ancestor chain used by en55. It includes ancestors with a title and public path in root-to-parent order, followed by the current entry. The block is emitted when there are at least two items. The audit allows this automatic block to be absent. An explicit `itemListElement` is rendered as configured, including an empty array. When an automatic entity is omitted, references in the graph are matched using the request URL and inline `@base`.

## Audit reports in Admin

The site audit page and the page or module inspection dialogs expose separate read-only reports. Use `inspect` for scope, score, and progress, then `readDataset` for issues and review items by rule. The site report covers the latest Service run. A dialog covers only its inspected versions. Unverified zeroes and site-wide rules that do not apply locally are returned as null. The site health page also has a separate configuration score over applicable checks.

### Crawl and index evidence

The audit starts with CMS-planned public URLs, the default sitemap, and same-host sitemap declarations in `robots.txt`. It follows public internal links and numeric pagination, with a shared limit of 5,000 additional URLs. XML sitemap entries require exactly one absolute HTTP(S) location. Text sitemaps, RSS 2.0, Atom 1.0, gzip sitemaps, and image and video declarations are supported. Media URLs do not enter the page crawl queue. RSS and Atom can cover only recent items, so feed omissions do not establish missing CMS pages.

Canonical and hreflang can come from HTML or HTTP `Link` headers. Conflicts are reported. XML `xhtml:link` can supply the expected alternates when neither page source has them. Internal canonical targets are checked for direct status and Googlebot indexing restrictions. The audit reads robots meta and `X-Robots-Tag`, reports expired Google `unavailable_after` in UTC, and retains the original redirect status and `Location` while following up to ten same-origin public hops.

Product checks inspect JSON-LD, Microdata, and RDFa in the initial HTML, including a page's primary product and `ProductGroup.hasVariant`. They report missing required offers or review data and separate optional recommendations from issues affecting the health score. See the audit's actual rule results for evidence. Google indexing and rich-result eligibility require separate verification.

Product JSON-LD inspection expands inline contexts, aliases, namespaced properties, `@reverse`, and supported containers. It merges matching `@id` values only within the same graph scope and treats `@json` as a literal. Product groups need a name and qualifying variants. Duplicate groups, mismatched group identifiers, or variants without distinguishing identifiers can count as issues. GTIN checks validate length and the GS1 check digit and recognize uncompressed 14-digit GS1 Digital Links. Actual registration requires separate confirmation.

The product check requires a name and qualifying offer, review, or aggregate rating. Where the report considers minimum requirements satisfied, optional currency, availability, expiry, and incomplete offer or review details are recommendations. The inquiry-only switch applies to that module's product checks and leaves structural issues in place. Article and merchant listing recommendations do not affect the audit score. Breadcrumb and video checks have separate required properties. The audit also flags descriptions that repeat a heading or product name, and potential sentence spacing or untranslated-name issues for human review.

The sitemap discovery directive in `robots.txt` is `Sitemap:`. Where product entities reference one another, the audit checks a primary product explicitly tied to the current URL through its resource ID or `mainEntityOfPage`. Without `mainEntity`, a unique product in `about` can identify the page subject. These checks complement the recipe's independent JSON-LD output check.

## Usage

Management endpoints under `/_/admin/cms-seo/` read and save site, module, page, and language data. For example, `PATCH /_/admin/cms-seo/site-update` submits a recipe with `expectedRevision`; `POST /_/admin/cms-seo/locale-generate` produces candidates without saving them.

## Notes

Theme evaluates SEO recipes. When results are empty, titles fall back through entry title, site title, and theme name; descriptions fall back to entry and site descriptions. If the recipe provides no valid share image, the language-level SEO image, entry image, and site share image are tried in order. Page accessibility, sitemap inclusion, and indexing permission are distinct conditions; previews and error pages handle robots separately.

Site → SEO opens the Checks tab with the current report. Settings opens its Basic tab for site and module SEO recipes. Switch to the robots.txt tab to edit crawler rules. Start a full scan from the audit tab. In a site module’s page list, choose Check page SEO from the row menu to check all eligible public language versions of that page, review findings by URL and use Recheck on a language row to update only that result. Recheck all languages refreshes the list and checks every eligible version. This check is independent of full-site reports. All scans are started manually. The persistent queue checks sitemap files and the pages the CMS expects to list on the active site's independent public domains. Checks cover HTTP status, redirects, titles and descriptions, duplicate titles, indexing directives, canonical URLs, hreflang targets and sitemap membership. The audit checks H1 headings, internal link status, and hreflang responses and return links. It also checks the HTTP status and media type of page responses, the document language, images without an alt attribute, and whether public robots.txt allows Googlebot and Bingbot to crawl the page. An unreadable policy is reported separately. An empty alt attribute is accepted for decorative images. Full scans follow same-origin page paths and numeric page query links, with up to 5,000 additional URLs per run. When the time budget expires the report identifies incomplete checks. Each URL has a 20-second inspection budget and a 4 MiB response body limit.

Starting a new scan replaces the previous results; only one scan can run at a time. The ring tracks page scan progress (excluding sitemap files). The health score is the percentage of scanned pages without findings, and remains blank until a page is scanned. Each check counts affected URLs once. Open it to inspect URLs and evidence, or an empty list when none match. During or after a scan, open a check and use the refresh button at the end of a row to recheck its URL. Select multiple rows and choose Recheck selected from the bulk actions menu to update those URLs in the latest scan. Apply database migrations `0002_seo_audit`  , `0003_seo_audit_metadata` and `0005_seo_audit_rechecks` and run a background consumer.

The ring measures page health. During a crawl, the document language is compared with the CMS locale, and sitemap entries must have exactly one absolute HTTP(S) location.

## Entry Points

- `packages/service/features/cms/seo/service.ts`: site, module, page, and language configuration.
- `packages/service/features/cms/seo/generate.ts`, `work.ts`: candidate generation and background maintenance.
- `packages/service/features/cms/seo/validator.ts`, `route.ts`: management requests and routes.
- `packages/platform/theme/seo.ts`: public-page SEO evaluation.
- `apps/admin/src/features/cms/seo`: Admin SEO UI.

The audit compares the effective SEO recipe’s declared entity types with top-level and `@graph` entities in the public JSON-LD. Missing static types are reported by URL and type. Product details can publish factual `Product` data. Eligibility for Google product snippets additionally depends on qualifying offer or review data.

For a module whose products are available by inquiry only, turn off **Check product snippet eligibility** in its SEO settings. The agent API uses `PATCH /_/admin/cms-seo/module-save` with `moduleId` and `productSnippetCheck: false`. Omitting `includeInSitemap` and `content` preserves the current sitemap setting and recipe. After a scan or recheck, pages missing snippet fields appear under the inquiry-only exemption with a URL and reason. The pending findings count excludes these records. Public JSON-LD and Google eligibility evaluation follow their existing rules.

The audit flags descriptions that repeat the H1 or product name. It also suggests reviewing English sentences joined without a space and multiword Latin product names repeated on a linked Latin-script alternate when the current locale uses another script. Shared brand names can be intentional.

## Local verification

With `npm run dev`, start a scan or recheck individual or selected URLs from Admin to inspect pages served by `http://localhost:3000`. Page links in the results also open the local preview. Results appear in the audit panel and are stored in the local database. The scan follows the local renderer’s first independent domain and checks canonical and internal links against its configured URLs.

With `npm run ops`, scans and rechecks use the remote site’s configured public domains and store results in the remote database.
