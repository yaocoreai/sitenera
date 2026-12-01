# Merchant Product Feed

## Description

The CMS can generate a Google Merchant Center product feed for a page module. Each module has one JSON template and a public URL at `/merchant-{moduleKey}.xml`; modules without a template do not produce a feed.

## How It Works

Config stores each module’s template under the private key `cms.site.merchant.<moduleId>`. Migration `0004_merchant_config` copies existing templates into config records and removes the old table.

The template maps product attribute names to SEO template strings. `id`, `title`, `description`, `link`, `image_link`, `price`, and `availability` are required. Templates can access the current entry, its parent, the module, the site's default currency, the current language's canonical URL, and resolved references.

Each published page entry meeting the public and sitemap conditions produces at most one product. Invalid entries are skipped, and only the first item with a given `id` is retained. Prices are formatted using the site's default currency; availability must be `in_stock`, `out_of_stock`, `preorder`, or `backorder`. Image URLs must use HTTP(S).

The feed follows the site's language and domain routing rules, and product links use the current request's origin. Use a stable identifier such as `{{ entry.id }}` for the same product across languages.

## Usage

Create a template for a page module in Admin under Site → SEO → Settings → Merchant and select a domain and language to export XML. The public address is only the real path, such as `/merchant-product.xml`. `/de/merchant-product.xml` does not produce a feed; after a file and redirect miss it is looked up as a page. Management routes under `/_/admin/cms-merchant/` list, read, save, delete, and export templates.

## Notes

Each entry currently represents one product. Create separate entries for variants and provide `item_group_id` in the template. In development, public URLs use the first independent domain; localhost cannot be submitted to Google Merchant Center. A public URL reads the 60-second result cache first and queries only on a miss; concurrent misses on the same cache share one query. Saving or deleting a template deletes that cache, and the next public read writes it again from the database. Admin export queries the database on every request.

## Entry Points

- `packages/service/features/cms/merchant/route.ts`: management endpoints.
- `packages/service/features/cms/merchant/feed.ts`: entry queries and product document generation.
- `packages/service/features/cms/merchant/template.ts`: template validation.
- `packages/service/features/cms/contract/merchant-xml.ts`: RSS 2.0 serialization.
- `apps/admin/src/features/cms/merchant/pages/merchant-management-page.tsx`: template management and export UI.
