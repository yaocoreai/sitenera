# CMS Domains

## Description

`cms-domain` manages independent domains and aliases for the single site, with list, create, update, reorder, and delete APIs. See [CMS Payload](cms-payload.md) for public domain selection.

## How It Works

Domains are stored under configuration key `cms.site.domains`. Hostnames are lowercased and trailing dots removed; duplicates are disallowed, with at most 100 domains per site. New domains are appended and the Admin list can reorder them. A domain may specify a supported public language. Neither `path` nor `host` limits the number of independent domains, and several independent domains may use the same public language.

An `independent` `canonicalPolicy` does not redirect and may reference a site file as its IndexNow key. An `alias` requires an absolute HTTP(S) target without credentials and a 301 or 302 status, and does not keep a key association. The key file must be the text file that this domain actually serves in public, at `/{key}.txt`, with the key as its body. Creation defaults to `independent`. The last independent domain cannot be deleted or converted to an alias, and domains referenced by site files or document injections cannot be deleted.

| State | `redirectTo` | `recoveryEnabled` | Request handling |
|---|---|---|---|
| Independent | null | false | Serve the website |
| Alias | Required | false | Redirect with 301 or 302 according to `redirectStatusCode` |
| Independent with recovery | Previous 301 template | true | Serve the website and accept matching visitors from the former target |

Only a saved 301 alias can enter recovery directly. Its target must be another independent domain of the site with recovery off. Submit `canonicalPolicy: "independent"` and `recoveryEnabled: true` to inherit the address. The template stays read-only during recovery. Turning recovery off clears the address and status code. Renaming the target rewrites its hostname. Removing the target or converting it to an alias clears the address and disables recovery. In path routing the recovery prefix cannot equal the target’s unprefixed locale segment. Single and bulk writes check the final domain graph and reject internal alias cycles. External targets support alias redirects only.

Updates and deletes require `expectedRevision`. Updates advance the domain revision, while the configuration document has its own concurrency version. See [Site](cms-site.md) for complete domain lists submitted through the site API.

## Usage

Management endpoints are `GET /_/admin/cms-domain/list`, `POST /_/admin/cms-domain/create`, `PATCH /_/admin/cms-domain/update`, `POST /_/admin/cms-domain/reorder`, `POST /_/admin/cms-domain/indexnow`, and `DELETE /_/admin/cms-domain/delete`. There is no single-domain HTTP read route. `reorder` requires `ids` to contain every domain once in the new order. `indexnow` submits the current indexable public URLs once for each selected independent domain in `domainIds`.

### Choosing a redirect

| Customer scenario | Action |
|---|---|
| Campaign, trial or reversible move | Use the default 302. The response uses `no-store`, so reopening the old bookmark requests the old site once the domain is independent again. |
| Rebrand or regional site consolidation | Check the homepage, deep links and queries with 302 before switching to 301. Use `${path}` to preserve product bookmarks. A fixed landing page can return only that path and cannot reconstruct the original product URL. |
| Several regional sites share a target | Configure the appropriate prefix for each source. When a region returns to its own site, use its recovery link in the existing region selector. Direct visitors can stay on the target. |
| Partner site or external store | Use 302 if the move may be reversed. External targets cannot participate in CMS recovery. After reverting a 301, ordinary bookmarks with a cached redirect must wait for it to expire. |

Public alias 301 responses without a query use `Cache-Control: public, max-age=60`. The Cloudflare cache header specifies `max-age=300, stale-while-revalidate=60`. If a separate CDN, reverse proxy or edge rule serves the old redirect, clear or update it when switching domains and check the public response headers. The 60 seconds describe freshness in the browser. Upstream caches can extend the time a visitor sees an old redirect. Template and cache header changes apply only to new responses. A cached 301 still leads to its original destination. Visitors stay on the target if the arrival path no longer matches the current template.

### When typing the old address or opening a bookmark still leads to the target

A browser can follow its cached 301 without contacting the old site. If the path and Referer at the target are identical to a direct visit, the target cannot tell which domain the visitor chose and continues serving the page. Verify that the old domain still has working DNS and HTTPS and reaches the CMS. Save it as **Independent with recovery**, then choose **Copy recovery link** from its row menu in the domain list. Share the link through customer support or a region selector. It points to the old domain, for example `https://old.example/?restore=1`. On receiving the response, browsers that support `Clear-Site-Data: "cache"` can clear the old origin’s HTTP cache. Reopen the original bookmark to verify. If the redirect persists, clear the browser cache manually and retry.

If a 301 must be reversible immediately even for bookmarks without a Referer, plan a dedicated redirect endpoint before the first move and maintain it in the deployment. Point the old 301 at that endpoint and have it send a non-cacheable 302 to the regular page. On rollback, switch the endpoint to the old site’s recovery link. This adds one redirect and cannot change a 301 already cached with a regular page as its destination.

## Notes

Use an absolute HTTP(S) address without credentials, port, query or fragment. One trailing `${path}` is allowed. A fixed address drops the incoming path and query. For `https://www.example.com/ja-jp${path}`, home goes to `/ja-jp` and `/Products/?id=1` goes to `/ja-jp/products?id=1`. Both `${path}` and `/${path}` immediately after the host preserve the whole path. Paths are lowercased, repeated slashes collapse and non-root trailing slashes are removed. Query text is preserved except for all `ticket` parameters. Temporary redirects and redirects with a query use `no-store`. The expanded address is limited to 2048 characters.

Before locale or site redirects the target selects the source by Referer hostname. Variable templates strip a complete prefix only (`/ja-jp-extra` does not match `/ja-jp`). Fixed templates match the exact path and return that path. Multiple sources may share a target. A match returns a 302 with `no-store`, preserving the query except for `ticket` and existing `restore`, then appending `restore=1`. A valid visitor preview ticket keeps the visitor in preview; a stale ticket does not prevent recovery. The restored site serves content or a real 404 and sends `Clear-Site-Data: "cache"`. The marker stays out of canonical URLs and sitemaps. Cacheable target pages without a Referer vary on Referer. Recovery depends on the actual Referer and arrival path. Ordinary links may also match, and fixed addresses cannot reconstruct a lost path. Verify a move with 302 before switching to 301.

While an internal 301 alias is active, matching target paths already use the same Referer cache rules so a cached target page cannot mask a later recovery bounce.

IndexNow submission uses the indexable URLs on `https://<host>` and sends the key plus `keyLocation` to `https://api.indexnow.org/indexnow`. A domain with no usable key or no indexable URL is skipped, and the other domains continue. Each request carries at most 10,000 URLs, and further URLs continue in later requests. If a later request is rate-limited, rejected, or unreachable, the count of URLs already accepted is still returned. IndexNow fetches the key file from the public site itself. Deleting a site file, or moving it outside the domain that should serve it, clears the association.

The target can cache a response without a Referer using `Vary: Referer`. An active internal 301 also applies the same Referer cache rules to matching target paths, so a cached target page cannot prevent a later recovery check.

## Entry Points

- `packages/service/features/cms/domain/service.ts`: domain writes, revisions, recovery transitions, and reference checks.
- `packages/service/features/cms/page/service.ts`: the Referer bounce.
- `packages/service/features/cms/domain/indexnow.ts`, `submit.ts`: key checks and IndexNow submission.
- `packages/service/features/cms/domain/validator.ts`, `route.ts`: management requests and routes.
- `packages/service/features/cms/domain-template.ts`: host and redirect-target validation.
- `packages/service/features/cms/site/document.ts`: site configuration documents.
