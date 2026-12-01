# Admin data views

`AppDataView` combines filtering, toolbar controls, a table or custom content, and pagination. The feature page owns applied filters, selection, requests, and writes. Service owns permissions, business validation, and persistence. See [Admin architecture](architecture-admin.md).

```mermaid
flowchart LR
  Draft["Filter draft"] --> State["Applied query state"]
  URL["URL filters"] <--> State
  State --> Query["TanStack Query"]
  Query <--> Service["Service API"]
  Query --> View["AppDataView"]
  View --> Write["Feature write"]
  Write --> Service
  Write --> Query
```

## Filtering and the URL

Declare fields with `FormFieldSchema` and pass Zod through `filterForm.schema`. Build requests from applied values and keep the user's edits in the draft until submit. Reset the page, cursor, and selection as the query scope changes. Compute `filterCount` from active conditions.

- Standard lists provide `filterForm.defaultValues`, `fields`, `onSubmit`, and `onReset`. Routed lists use `filters` by default and restore non-default values on load.
- When the page queries directly from the URL, use `useAppDataFilterQuery` and pass the result as `filterForm.query`. For dynamic CMS fields, wait for definitions and controls before applying restored filters.
- Use `urlQuery: false` for temporary or independently managed filters. The CMS entry picker uses `filterUrlQuery={false}`. Use separate parameter names for multiple lists on one route.

URL values are JSON objects encoded with `URLSearchParams`. Keep only serializable fields that differ from defaults. Reset removes the relevant parameter and keeps other query values and the fragment. Invalid JSON, unknown fields, invalid types, and retired options fall back to defaults. The automatic path also applies the configured schema. Custom controls can supply `queryValue.encode` and `decode`. `uuidReferenceQueryValue` encodes only a validated reference and ID. Password controls stay local. Set `queryValue: false` for other local or sensitive values.

## Reading, sorting, and pagination

- Query keys include scope, filters, sort, page or cursor, and page size. Feature code maps applied values to API inputs.
- Supply row data, column definitions, and loading, empty, and error states to `AppTable`. Use stable row IDs. Share column order and visibility with `AppDataViewOptions`. A column can use the registered `meta.valueType` renderer.
- Use `manualSorting` for server lists and map column IDs and directions to API fields. Local sorting works for complete data. The feature decides when drag ordering is allowed and persists the result. See [CMS entries](cms-entry.md).
- Offset pagination is one-based. Correct out-of-range pages after receiving the updated total. Cursor pagination records prior cursors and uses `nextCursor` for forward navigation. Reset to the start when filters, sort, or page size change.
- Use `AppTable.tree` and `onLoadChildren` for lazy branches, with parent and query inputs in each branch key. Use `AppTable.expandable` for details.

Use `filterForm.urlQuery: false` when the picker or feature owns its filter state. Numbered lists use `pagination`. Cursor lists use `cursorPagination` and their own navigation history. Feature clients in `api/modules` call `/_/*`.

## Writes and refresh

Validate edits in `AppForm` and submit through the feature API. Shared controls and cells are registered centrally. Feature-specific controls can be passed through `controls`. Use `useAppDataBatch` for selected IDs and execution locking. `latestListedRows` can read current revisions before a confirmed batch. The standard `run` stops at the first failure and reports both successes and failures through `onSettled`.

Update or invalidate affected list, detail, selector, and tree queries after a write. A CMS category reorder refreshes the affected collection and filters. A tree reorder refreshes the parent branch and affected flat lists.

## Code entry points

- [Shared data components](../apps/admin/src/common/data/index.ts) and [query encoding](../apps/admin/src/common/data/data-filter-search.ts)
- [Table implementation](../apps/admin/src/common/table/table.tsx) and [form registration](../apps/admin/src/config/form.ts)
- [Member list](../apps/admin/src/features/member/pages/member-accounts-page.tsx), [queue list](../apps/admin/src/features/internal/queue/pages/queue-executions-page.tsx), and [CMS entry browser](../apps/admin/src/features/cms/form/module-entry-selector/module-entry-browser.tsx)
