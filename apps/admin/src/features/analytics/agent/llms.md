# Analytics, search performance, and keywords

Admin uses the same site analytics data across `/cms/analytics` and its trends, pages, acquisition, audience, engagement, actions, search, features, goals, retention, experience, and technology views. Use the same site and date range when comparing views. Report the comparison window, filters, denominator, sampling, quality flags, and missing values.

- Start with `analytics/overview` for traffic, channels, pages, and retention. Each view selects the relevant dimensions from the shared query result.
- Use `/cms/search-performance` for search performance, keywords, landing pages, and Bing data. Inspect existing coverage and configuration before syncing, then reread the same scope. Sync updates the current site's analytics data.
- Use the dedicated keyword plan and SERP endpoints for plans, samples, and checks. Before saving settings or triggering sync, verify site, keyword, and source. Use result timestamps to interpret changes.

## Diagnose a drop in Google organic search traffic

1. Find `search-drop-summary` in the analytics guide with `admin_assistant_api_describe` from any Admin page. Check the Search Console property, country, device, sync status, and comparison dates. The comparison uses adjacent seven-day windows in `America/Los_Angeles`. Its end date is the latest date covered by the sync. Rankings include only queries observed on all seven days in both windows.
2. Call `search-drop-pages` for comparable queries with the largest click losses. Pass `scope.siteId`, `scope.revision`, and `windows.current.to` as `endDay`, plus `keyword`. Each period returns at most 20 URLs, paired by source URL. A null indicates no verifiable record for that period. Report insufficient observation days, failures affecting either period, and truncation. Reread the summary if the API returns `search_drop_scope_changed`.
3. Use `landing-diagnostics` from the [SEO management guide](/llms/cms-seo.txt) for verified declining URLs. Pass the site, host, and path. Use the current page SEO and redirect settings as evidence alongside clicks in each window and their difference. These diagnostics are read-only.

## Overview fields by view

| View | Read from `data` |
| --- | --- |
| Overview and trends | `totals` covers page views, sessions, users, engaged sessions, new visitors, and engagement milliseconds. Use `series` for daily data, `weeks` and `months` for rollups, and `comparison` and `yearAgo` for comparisons. |
| Pages and sources | `pages`, `landingPages`, `channels`, `sources`, `referrers`, `campaigns`, `domains`, `locales`. |
| Audience and technology | `countries`, `regions`, `devices`, `browsers`, `operatingSystems`, `screens`, `hours`. |
| Engagement, actions, search, and goals | `pageEngagement`, `clicks`, `externals`, `copies`, `shares`, `downloads`, `videos`, `scrolls`, `searches`, `searchMisses`, `searchClicks`, `conversions`, `features`. |
| Retention and experience | `retention` includes `available`, `cohorts`, `frequency`, `gaps`, and `streaks`. Experience uses `quality`, `vitals`, and `errors`. |

Dimension records usually contain `key`, `pageviews`, and optional `label` and `path`. Interpret them using `scope`, `sampled`, `usersAvailable`, `cumulative`, and `note`. Preserve null values for user counts and comparisons.

Search performance returns configuration scope, `revision`, `syncedAt`, `error`, date windows, and `daily` records. Landing page queries return `configured`, `from`, `to`, `items`, and `hasMore`. Each item has `url`, `clicks`, `impressions`, `ctr`, and `position`. Check the current revision and settings before saving a SERP channel. Monitor plans with registered keywords and enabled channels.

With `exactKeyword`, rank samples include a 28-day `trend` for that keyword, optionally restricted by `channelId`. `trendRange` describes the Service date range and UTC time zone. Pagination and sorting affect only `items`. Without `exactKeyword`, `trend` is empty and `trendRange` is null.
