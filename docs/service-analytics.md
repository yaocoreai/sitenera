# Site Analytics

## Description

Site analytics collects first-party visits and provides Admin reports. Detail is written to [Telemetry](service-telemetry.md), and long-term daily totals to the application database. It does not read Google Analytics data.

## How It Works

The browser sends events to `POST /_/public/analytics/collect`. Production resolves the site from the request host; development uses the first independent domain in saved order. The client cannot select a site ID. Events are ignored for previews, bots, unavailable sites, or visits where collection is disallowed. Geographic results, the consent policy, and visitor choice jointly determine permission; see [CMS Consent](cms-consent.md).

Pages where collection is allowed issue visitor cookie `wu_a`. Collection derives a visitor digest using `CRYPTO_DOMAIN_ANALYTICS_IDENTITY`; without a valid cookie, that collection generates a temporary identifier but the endpoint does not issue a cookie. Sessions are stored locally in the browser, with a new session after 30 minutes of inactivity. Page views and interactions are stored as detail. Successful public form submissions can also record conversions server-side, without making form success depend on detail writes.

The background `analytics.rollup` job aggregates site, entry, language, and channel totals by day. The most recent 90 days of detail support additional dimensions; older reports use retained daily totals, cannot reconstruct all detail dimensions, and cannot accurately deduplicate visitors across days. Workers Analytics Engine queries can be sampled; local DuckDB queries are not. Reports and closeout use their respective time-zone fallback rules.

Daily trends are grouped in the detail backend using the query timezone, without one request per day or reliance on the date field saved during collection. Changing the analytics timezone therefore changes calendar-day boundaries for subsequent queries.

## Usage

Public collection is `POST /_/public/analytics/collect`; Admin settings and reports are `GET /_/admin/analytics/settings` and `GET /_/admin/analytics/overview`. The collection body must satisfy `analyticsValidator.collect`, including UUID-formatted `nonce`, `sessionId`, and `pageviewId`. A missing host, deduplication hit, or unmet collection condition can return 204 without recording an event. Admin reports require administrator credentials.

Site → Rankings opens Keyword discovery for the last 28 days. Sync works with an empty watchlist. Google discovers up to 100 queries per sync and fetches finalized daily metrics for discovered and manually tracked terms. Bing shows the top queries returned by GetQueryStats, updated weekly. Filter by keyword and engine, select a term to see its observations and matching CMS pages by language, or follow it. Add keywords manually in Keyword tracking. The shared watchlist holds up to 100 terms.

Under Settings → Google, enter the Search Console property and upload the service account JSON. Enable the Search Console API and grant the account read access to the property. Country and device are optional. Under Settings → Bing, enter the verified site URL and the API key from Bing Webmaster Tools. Google and Bing sync daily at 09:10 and 09:15 UTC respectively or on demand from Keyword discovery. The config service stores connections, watchlist and sync state privately, with credentials encrypted.

Under Settings → SERP Provider, set each channel’s engine, target domain, country, language and credentials. In Keyword tracking, use the settings icon on a row or select multiple keywords and choose Configure selected keywords. Enable or pause tracking, choose channels and set the query frequency for those keywords. Newly followed keywords use all available channels daily by default. Other frequencies are every three days, weekly and manual only. On due days Google dispatches at 09:20 UTC and Bing at 09:25 UTC. Manual checks keep the schedule and reuse the same UTC day’s sample for the same keyword and channel revision. Keyword tracking lists each followed term, including terms awaiting their first check. Open a term to see its ranking history across channels and matching pages, or select a channel to run a check. New configurations include built-in Google and Bing channels using the site’s independent domain. If no domain is available, enter one first. Built-in queries run through the queue without credentials. Search engines may rate-limit or block them. Unreadable responses are recorded as failures. SerpApi and DataForSEO require credentials and may charge per query. Workers store desktop organic snapshots in R2 and record the first matching position and URL for the domain or a subdomain in the top ten results in D1. Apply migrations through `0012_serp_channel_time` when upgrading.

### Diagnose a Google Search traffic drop

The Admin assistant can start from any signed-in page. First read `search-drop-summary` for the Search Console scope and comparison windows. Then use `search-drop-pages` with that site, configuration revision, end day, and keyword. Use `landing-diagnostics` to inspect current CMS configuration on affected landing pages. The comparison covers adjacent seven-day windows in `America/Los_Angeles`. Rank only terms observed on all seven days in both windows and report insufficient coverage or synchronization failures. Landing comparisons use up to 20 Google URLs per window and identify truncation and unavailable periods. Missing observations remain unknown. CMS diagnostics apply only to configured site hosts and report current index, sitemap, or redirect settings. Historical causes require separate evidence. [Search drop implementation](../packages/service/features/analytics/search-drop.ts)

## Entry Points

- `packages/service/features/analytics/collect.ts`: collection and consent checks.
- `packages/service/features/analytics/dataset.ts`: detail Dataset.
- `packages/service/features/analytics/rollup.ts`, `report.ts`: daily rollup and reporting.
- `packages/service/features/analytics/route.ts`: public collection and Admin reads.
- `packages/platform/telemetry`: detail storage and query drivers.

Foreground dashboard views covering today refresh every five minutes in the reporting timezone. Background tabs pause polling and refetch stale data on return. Rolling presets move with the reporting date, while custom ranges stay fixed. When detail is sampled, use finalized, unsampled daily totals in the same timezone to fill missing trend days. Suppress cross-day unique visitors when daily totals cannot be deduplicated.

The public collector derives visitor identity from `wu_a` using `CRYPTO_DOMAIN_ANALYTICS_IDENTITY`. It deduplicates new visitors on the cookie issuance day in the reporting timezone. A missing valid cookie permits a temporary event identity without issuing a new cookie from the collector. Hidden previews and requests disallowed by consent are ignored. Public document warming does not execute analytics. Form conversion recording does not change an otherwise successful form result.

The Search Console sync first finds Google's latest final date with data, then updates the 28-day window with up to 100 discovered queries plus tracked terms. Discovery and landing pages retain the last successful window. Bing uses its last successful weekly query results. A successful check outside the top ten contributes to query count and leaves the latest ranking empty. The keyword sidebar finds enabled pages by searchable content and SEO fields, and links to language variants. Up to 100 keywords can be tracked.
