# CMS Entries

## Description

`cms-entry` manages entries in modules. Admin can edit, copy, and query them; public APIs provide a schema and queries for visible fields. See [CMS Modules](cms-module.md) for module types.

## How It Works

Entries are identified by `id` and stored per module in `cms_entry_{module_key}`. Each top-level field has one physical column named by its key. Registered types determine storage: objects, arrays and trees encode the whole value as JSON text, regardless of nesting. With 14 system columns, schemas exceeding 86 top-level fields are rejected. Search text and reverse references use the shared `cms_index_search` and `cms_index_references` tables. Model entries have no page. Creating an entry in a page module requires page parameters and a non-`error` template and associates a `cms_pages` record. The home page `/` cannot be deleted or moved to another path. Page and entry revisions are committed together on update; parent-child entries cannot form cycles, and entries with children or content references cannot be deleted.

Page and model entries accept an internal note in the top-level `remark` property of the admin API. Notes support line breaks and up to 500 characters. Omit the property to retain the note or pass `null` to clear it. The page editor displays the same note.

A top-level `modules` field with a declared target stores an ordered JSON array of entry IDs. The service restores the reference address from the field declaration when reading. Filtering by ID uses the shared reverse index. When the target module is the current module's parent, `contains` uses the same membership rule as a category branch: the primary category is the parent entry, additional categories come from the reverse index, and both include all active descendants reached through active categories. An admin category filter therefore matches articles and products that store only the parent entry.

For a top-level entry field, `searchable` controls keyword matching when its type can extract plain text. Omitting it uses the type provider’s default. Theme sync treats a change to `searchable` as a field-definition change: it rebuilds that model's entity table and discards the existing entries and their search index.

Copying creates a new entry and independent page path and copies fields, references, available translations, page-language content in `cms_page_locales`, and SEO data. Data created by the operation is cleaned up on failure. Translation work can still handle incomplete target languages.

`schema` returns enabled entry fields. Public schema and query use only public fields, and private models appear absent to public APIs. Queries use structured filters and sorting rather than raw SQL; filters and sorting use default-language values, while `locale` affects returned values and keyword search. Missing current translations fall back to source values. Queries do not exclude inactive entries by default; set `requireActive: true` to do so.

A public query reads the entry rows first, then recursively resolves references through the registered public types. The same `reference` and `id` are queried once. Entry translations are loaded after that walk. After the merge, fields are collected again by field type, and new ids are queried with the same deduplicated set. A `{ reference, id }` value inside `json`, `table`, or plain text is not a reference. Resolved targets go in `refs` while fields retain their reference shape. Missing targets do not fail the whole query. Entity-model reference results exclude private fields. `resolve` returns only found entries; page modules may include addresses, while model modules have no page address.

Filters, sorting, and pagination may bind at most 100 parameters in total to match D1’s per-statement limit. Queries exceeding that budget return a validation error and require fewer filter values.

Public queries may use `fieldKeys` to return only selected fields (an empty array returns no fields) and `referenceScope: "assets"` to resolve only asset references. Omitting both returns all public fields and resolves all references. Listing pages use field projection and asset-only references to avoid expanding product-to-product links. Setting `includeTotal` to `false` skips the matching-row count, and the response `total` is 0. Setting `plainDocuments` to `true` keeps only a plain-text node for `rich` fields and omits their original structure and references; omitting it still returns the full document.

## Usage

Public routes are `GET /_/public/cms-entry/schema` and `POST /_/public/cms-entry/query`. Management routes also list, read, create, copy, update, delete, `POST /_/admin/cms-entry/reorder`, and `POST /_/admin/cms-entry/resolve`. Dragging submits the moved entry and its new neighbor; that one request writes the sort order. The module schema and validators define query fields and supported operators.

### Category membership and ordering

A top-level non-localized `modules` field can store ordered category references and update the shared inverse index. Use `categoryBranch` for a field's selected category and enabled descendants even without a parent module. When the category module is the primary parent module, filtering includes both the primary parent and additional references along the applicable branch.

Declare `categoryLists` with a unique `key`, the field name, and optional `includePrimaryParent` and `includeDescendants`. Including the primary parent requires the field's target module to match `parentKey`. Query with `categoryList: { listKey, categoryEntryId }`. Service verifies membership, applies that list's independent order, then paginates. Rows without overrides retain their original order, creation time, and ID ordering. Admin supports drag ordering when exactly one declared category is selected.

The category-order table stores overrides by module, list key, category, and entry. Installation or sync applies declarations. Removing or rebinding a list clears its overrides, while unchanged bindings retain them. Creation uses a position above existing entry and category overrides. See [Modules](cms-module.md).

For existing deployments, `0024_entry_category_list_orders` introduces `cms_category_list_orders`, which stores ordering overrides only. `0026_entry_category_reference_index` adds the covering index for attached categories. Service reads membership by category, field, and source locale, then merges and deduplicates primary memberships. Where these changes are present in a consolidated baseline, use the applicable release migration chain.

Public queries using `includeModuleFields: true` return a separate `moduleFields` object in the requested language, excluding private fields and resolving public references. `fieldKeys` continues to constrain entry fields only.

## Entry Points

- `packages/service/features/cms/entry/service.ts`: entries, page associations, and queries.
- `packages/service/features/cms/entry/reorder.ts`: places an entry beside its neighbor and writes the sort order.
- `packages/service/features/cms/entry/validator.ts`, `route.ts`: request validation and routes.
- `apps/admin/src/features/cms/modules`: Admin entry UI.
