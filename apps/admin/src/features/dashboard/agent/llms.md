# Dashboard

Use `/dashboard` to navigate between features. Read site health, status, traffic, and business summaries from the owning feature APIs. The dashboard has no write action.

- Use `GET /_/admin/cms-site/read` for the current site's domains and supported language count. See [Site settings](/llms/cms-site.txt).
- Get module and entry totals from `data.items` and each `entryCount` in `GET /_/admin/cms-module/list?siteId=<siteId>`. Read the theme total from `cms-theme/list`, the redirect total from `cms-redirect/list?siteId=<siteId>&page=1&pageSize=1`, and the asset total from `cms-asset/source-count?siteId=<siteId>`. See [Modules](/llms/cms-modules.txt), [Themes](/llms/cms-themes.txt), [Redirects](/llms/cms-redirects.txt), and [Assets](/llms/cms-assets.txt).
- Read traffic with `GET /_/admin/analytics/overview?siteId=<siteId>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>`. The dashboard selects date windows in the configured analytics timezone. See [Analytics](/llms/analytics.txt) for comparison periods, metrics, and limits.
