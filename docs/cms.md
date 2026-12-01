# CMS

CMS manages the single site's configuration, content structure, and public-page resolution. Management APIs use the `admin` audience; `cms-page` resolves public pages. CMS subdirectories form one business context. Table definitions are in `packages/service/features/cms/tables.ts`, and some site configuration is stored in configuration records.

## Documentation Index

- [Public Payload](cms-payload.md): visitor requests, references, and cache.
- [Site](cms-site.md), [Domains](cms-domain.md), [Consent](cms-consent.md): site configuration and visit decisions.
- [Modules](cms-module.md), [Entries](cms-entry.md), [Model Fields](cms-field.md): content models and fields.
- [Links](cms-link.md), [Assets](cms-asset.md), [Markdown](cms-markdown.md): content references and editing.
- [Path Redirects](cms-redirect.md), [Site Files](cms-file.md): path-level responses.
- [SEO](cms-seo.md), [Merchant](cms-merchant.md), [Manifest](cms-manifest.md), [Document Injections](cms-injection.md): search configuration and page integrations.
- [Page performance](cms-performance.md): HTML, Payload, and browser measurements.
- [Site Analytics](service-analytics.md): visit collection and reporting.

## Theme copies and synchronization

Copying a theme creates a draft with its layout, template instances, and available translations. Pages keep their template keys. Publishing checks all live page bindings. If a draft lacks a required instance, Service reports the affected routes and keys and keeps the current theme active.

Confirm synchronization from the Admin theme page. The progress route displays results. Opening or refreshing it does not submit another operation. Both modes cover the published theme and all drafts.

`cms-theme` owns themes, template instances, and editor tickets. `cms-sync` reads site definitions, modules, fields, and template seeds from the current `/_setting_` manifest.

| Mode | Effect |
| --- | --- |
| `add` | Add missing modules, fields, and template instances while preserving existing definitions and values |
| `replace` | Apply manifest definitions and remove omitted fields, modules, and template instances, including custom instances and their translations |

Removing a top-level field from a retained module clears that field's values and indexes and preserves its entries, pages, home page, and other fields. Incompatible field changes require a separate migration. Synchronization validates routes and existing parent relationships before writing. It rejects conversion to a model while the module still has pages. Replacement removes omitted modules and their content, with protection for the home page module. Pages with a removed template instance fall back to their module default, retaining route, status, remark, and content.

Interrupted cleanup resumes on a later sync. Missing cache or translation services leave cleanup pending, and affected module keys stay reserved until it finishes. See [Theme architecture](architecture-theme.md), [theme routes](../packages/service/features/cms/theme/route.ts), and [synchronization routes](../packages/service/features/cms/sync/route.ts).
