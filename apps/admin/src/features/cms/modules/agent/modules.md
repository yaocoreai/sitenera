# CMS modules and structure synchronization

Use `/cms/modules` to view the current site's content modules. Modules define their type, page capabilities, route prefix, and field structure. The module API supports reads. Installation and synchronization apply structural changes.

- Use `GET /_/admin/cms-module/list` to query by site, keyword, or status. Capture the module ID, key, and type. Only modules with standalone pages have page routes. See [CMS entries](/llms/cms-entries.txt).
- Open the theme synchronization dialog and select Add missing or Replace all to submit a sync. `/cms/sync` and `/cms/sync?mode=replace` display progress only. Opening or refreshing the URL does not submit a sync. Replacement removes records absent from the manifest, including custom template instances in the published theme and drafts. Use site, theme, and module reads to inspect the existing structure before syncing.
- After submitting `POST /_/admin/cms-sync/sync`, check modules, fields, and theme associations in the result. Verify with the module list, entry schema, and public URLs. Synchronization can affect forms, public queries, and page layouts.
