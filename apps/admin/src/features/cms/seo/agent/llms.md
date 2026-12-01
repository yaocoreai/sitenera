# SEO management

Read the settings for the scope you intend to change.

| Scope | Read | Save |
| --- | --- | --- |
| Site | `GET /_/admin/cms-seo/site-get` | `PATCH /_/admin/cms-seo/site-update` |
| Module | `GET /_/admin/cms-seo/module-list` | `PATCH /_/admin/cms-seo/module-save` |
| Page | `GET /_/admin/cms-seo/page-list` or `GET /_/admin/cms-seo/page-read?pageId=<id>` | `PATCH /_/admin/cms-seo/page-save` |
| Page locale | `GET /_/admin/cms-seo/locale-list?pageId=<id>` | `PATCH /_/admin/cms-seo/locale-save` |

## Save rules

- For site settings, send the current `expectedRevision`, the complete `content`, and `robotsTxt`.
- For a module, send `moduleId` and the `includeInSitemap`, `productSnippetCheck`, or `content` changes. To edit one property of the content object, merge the change into the object returned by the read endpoint before submitting.
- For a page, send `pageId`, `includeInSitemap`, and `noindex`. Both booleans are required. Omit `content` to keep the current override or send null to clear it.
- For a locale, send `pageId` and `locale` together with all `title`, `description`, `keywords`, `image`, and `noindex` values to retain or change. The request replaces that locale's override. Omitted text and image fields are cleared. An omitted `noindex` defaults to false.

Reread the appropriate scope after writing. Verify `includeInSitemap` and `noindex` separately for indexing changes.
