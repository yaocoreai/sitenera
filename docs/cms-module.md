# CMS Modules

## Description

`cms-module` defines how site content is organized. A `model` module holds referenceable data; entries in a `page` module can have public pages. Saving a module does not automatically create entries.

## How It Works

Each module has a unique `key`. A null or omitted `parentKey` permits only root entries. A module that names itself allows an entry to select another entry in that module as its parent. A different module key restricts parents to entries in that module. Every module permits root entries. Cycles between modules and cycles between entries are rejected. `groupKey` identifies the root; changing a parent updates descendants. Module list results include entry counts.

Page modules must be `public` and can configure a path prefix and default template. Model modules can be `private` and do not configure page paths. Private models cannot be read through public entry queries but can be referenced by page content. Theme manifests may also declare modules, which synchronization updates according to the declarations; see [CMS](cms.md).

Changing a page module's prefix also updates its page paths; path or revision conflicts cause the update to fail. The site must retain a page module with an empty prefix. A module containing the `/` home page cannot be changed to a nonempty prefix or a model. Modules with children or entries cannot be deleted.

## Usage

Management endpoints under `/_/admin/cms-module/` provide `list`, which returns all matching modules. Admin displays module definitions as read-only; module property values and SEO remain editable. After a model change is declared in the manifest, theme sync aligns `cms_entry_{key}` with that declaration and clears translations, reference indexes, and related caches for content it replaces or removes. Each entity model stores its key and ordered `moduleProperties` and `entryProperties` declarations in `cms_modules.fixed_schema_json`. The type registry derives the storage rules from those declarations.

### Tree and category views

A tree branch fetches one extra row to detect whether more results exist. It does not count the entire branch. Drag ordering for a single parent affects direct children. Requests with two anchors verify that both are still adjacent and correctly ordered. On conflict, Admin restores the prior view and refreshes. Creation returns the list to page one. For independent multi-category ordering, use [category lists](cms-entry.md#category-membership-and-ordering).

A tree view uses `parentKey` and `parentEntryId`; cross-module parents use a flat view. Equal sibling order is resolved by `listCreatedAt`. Keyword or exact filters search the whole module and show matching rows with their parent path. Filtering by a primary parent or attached category preserves the public manual-order and creation-time ordering. Installation and sync add the tree indexes over `parent_entry_id`, `sort_order DESC`, `created_at`, and `id`, with a second version adding `status` after the parent key. Existing tables are reused when field definitions match.

## Entry Points

- `packages/service/features/cms/module/service.ts`: module tree, visibility, and page paths.
- `packages/service/features/cms/module/validator.ts`, `route.ts`: management requests and routes.
- `apps/admin/src/features/cms/modules`: Admin module and entry UI.
