# SEO audit

Use `/cms/seo?view=audit` to inspect crawling and page SEO issues. Read configuration and overview before reusing a run, starting a new one, or checking one URL. Start, cancel, and recheck apply to the current site's audit. Work may be asynchronous. Track it with run details, versions, and overview. See [SEO settings](/llms/cms-seo.txt) for content changes.

- `GET /_/admin/cms-seo-audit/versions?pageId=<id>` returns auditable language versions for a page. Each item includes `url`, `locale`, and `openUrl`.
- Starting an audit returns a run ID. Find it in the overview, then page and filter through the detail results.
- The Admin assistant uses report `inspect` to read scores, progress, scope, and totals, and `readDataset` for `issues-by-rule` and `reviews-by-rule`. The site report uses the latest Service run. Page and module dialogs summarize the versions checked in that dialog. A target can match multiple rules, so sums count rule hits. Unverified zero counts and site-level rules that do not apply to a local report return null.
