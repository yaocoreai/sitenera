# CMS Site

## Description

The Site page opens on Checks. The first row links to the latest SEO audit and shows its state and available results. Before the first run it shows Not audited. The site score and configuration issue count use applicable configuration checks only. The default comment policy row shows whether site comments are enabled and links to comment settings. Disabled comments do not affect the score. Refresh the list to read the current configuration and latest audit summary. Select a configuration check to open its settings. Configuration contains Basic, Properties, the web app manifest, and consent settings.

`cms-site` creates, reads, and updates the single site, whose fixed identifier is `site`. Management endpoints use the `admin` audience. The public icon endpoint does not require a login.

## How It Works

The site document is stored under configuration key `cms.site`; domains and consent are stored under `cms.site.domains` and `cms.site.consent`. Reads combine the three configurations. There is no separate site table, and content records are not partitioned by site ID.

A site contains source and supported languages, language routing, default currency, and status. `defaultLocale` is the source-content language and must be supported. Source language and currency cannot change after creation. Time uses UTC. Updates require `expectedRevision` and check concurrency against the site configuration version.

`localeRouting` selects public languages. Neither mode limits the number of independent domains. `path` publishes several languages on every domain: the domain's default language has no prefix and other languages use `/{locale}`. `host` assigns one language to each independent domain, several independent domains may use the same language, and hreflang and language switching use the first independent domain in saved order. The default is `path`; a domain without a default language uses the source language for its unprefixed routes.

An update that omits `domains` or `consent` preserves the existing value. Submitting a domain array establishes its new order, matching by id across renames or by hostname when id is omitted. Supply the domain revision to detect concurrent edits. The last independent domain and domains still referenced by site files or injections cannot be removed. See [Domains](cms-domain.md) and [Consent](cms-consent.md) for separate management.

After saving, the site's translation group language declaration is synchronized. A synchronization failure does not roll back the committed site. The translation service retains translations for removed languages according to its retention period. Installation also provisions default configuration and content.

The site icon reads the `seo_favicon` field. When that value points at a published storage image, the icon endpoint returns the file. When the address is a site path or an HTTPS address without credentials, the endpoint redirects there. Otherwise it returns the framework mark written in code, black by default. The `color` query takes a 3-digit or 6-digit hex value and changes the fill only when the response is the framework mark. A file or framework mark uses a short public cache. A redirect is not cached. The site name is only for the admin endpoint: it reads the `title` field and is Sitenera when that value is blank. A theme does not use a name endpoint.

## Usage

Management endpoints are `GET /_/admin/cms-site/read` and `PATCH /_/admin/cms-site/update`. The public icon is `GET /_/public/cms-site/icon`. A theme uses an icon already present in the page payload, and uses this address only when the payload has no icon. It does not call a name endpoint. The admin shell, sign-in page, and browser-tab icon use `GET /_/public/admin/icon`, and the name uses `GET /_/public/admin/name`. Those admin endpoints call this site service. See the routes and validators for methods and request fields.

### Locale reconciliation

Supported locales and their declaration revision commit together. `cms.site-translation.reconcile` retries the `site` group's declaration and source registration for historical theme, template, page, and category documents. Existing registered content can translate while definitions are unavailable. Higher revisions supersede older declarations. Failed install cleanup records the declaration revision for retry.

Locale or routing changes invalidate site config, public hosts, routes, and rendered document caches. Old requests can refill only their old generation. If post-commit invalidation fails, the management response still reflects the saved configuration and `cms.site-locale-cache.reconcile` retries. Path mode rejects enabled language prefixes shadowing existing routes, including when returning from domain mode. [Locale translation sync](../packages/service/features/cms/site/translation-sync.ts)

## Entry Points

- `packages/service/features/cms/site/service.ts`, `document.ts`: site and related configuration reads and writes.
- `packages/service/features/cms/site/icon.ts`, `framework-logo.ts`: the site icon and the framework mark written in code when none is set.
- `packages/service/features/admin/icon`: the admin public icon and name, which call the site service.
- `packages/service/features/cms/site/validator.ts`, `route.ts`: management requests, the public icon, and routes.
- `packages/service/features/install`: site initialization.
