# Admin tables

Management lists use `AppDataView` with `AppTable`. Use `AppTable` directly for embedded tables, trees, or expanded details, and `@admin/common/ui/table` for manually composed static reports. See [Admin design](../apps/admin/DESIGN.md#tables), [Admin architecture](architecture-admin.md), and [Data views](admin-data.md).

## Page and column configuration

Feature pages own applied filters, query keys, pagination, server sorting, and writes. Keep existing rows visible during background refresh. Pass `isLoading`, `isError`, `errorMessage`, and `emptyMessage` for initial states. Use a page header for page-level actions and the toolbar for filters, columns, and list actions. Keep wide tables scrollable within their container.

- Use `AppTableColumnDef<Row>` with `accessorKey` for data columns and stable `id` values for derived or action columns. Use `meta.label` for column settings, share visibility and order with `AppDataViewOptions`, and set `enableHiding: false` for required columns.
- Use `meta.valueType` and optional `meta.valueContext` for shared cells. A custom `cell` handles feature-specific display and actions. Without a renderer, simple values are shown directly and empty or unsupported values use a dash.
- Use `size` for a base width, `meta.autoWidth` to absorb available space, `meta.fitContent` to fit content, and `meta.pin` for pinning. Use `pinColumnsOnNarrow` only when narrow containers still need pinning. Trees can set `pinUtilityColumns: false`.
- Opt in to sorting with `enableSorting: true` and `AppTableColumnHeader`. Use local sorting for complete datasets. With `manualSorting: true`, map `sorting` and `onSortingChange` to server-supported fields and directions.

## Filtering and pagination

Declare filter fields, defaults, and optional Zod schema. Use one column on narrow screens and responsive combinations from `md`. Only a submitted filter draft changes the request. Reset page and affected selection or cursor state when filters, sorting, or page size changes.

Routed views store non-default applied filters as JSON under `filters`. Configure `urlQuery` for independent lists or disable it for local-only filters. For direct URL-driven requests, pass the result of `useAppDataFilterQuery` as `filterForm.query` and validate relevant business conditions before querying. Field codecs control special values and sensitive fields stay local.

Use `pagination` with `total`, `page`, and `totalPages` for numbered access. Use `cursorPagination` for cursor history and `hasNext` derived from the response. Cursor totals are optional.

## Selection, batches, and ordering

- Use stable `getRowId` values and `enableRowSelection`. For single selection, set `enableMultiRowSelection: false`. Select-all covers only eligible rows on the current page. The feature owns selection across pages and scopes.
- Use `useAppDataBatch` for confirmation, execution locks, and result handling. The batch menu can appear beside pagination. In `prepare`, use `latestListedRows` to retrieve current rows. Execution stops at the first failure. `onSettled` receives completed rows and the failure so the feature can refresh and explain the result.
- Use `tree` and `getSubRows` for hierarchy, `getRowCanExpand` and `onLoadChildren` for deferred branches, and `renderBranchFooter` for branch pagination. Use `expandable.renderExpandedContent` for per-row detail.
- Enable `enableRowReorder` only when the order can be persisted. Sorting normally disables drag. Use `keepReorderWhileSorted` only when valid for the feature. Flat `onDataReorder` returns reordered rows. Tree metadata lets the feature calculate the target order, within the same parent by default. The feature persists order, handles failures, and refreshes. See [CMS entries](cms-entry.md).

Use `@admin/common/data` for the view and `@admin/common/table` for embedded tables. Low-level static tables use `Table`, `TableHead`, and `TableCell`. Pass shared `columnOrder` and `columnVisibility` to the table and toolbar. Use the field's `queryValue` codec for URL filters, `queryValue: false` for sensitive fields, and `urlQuery: false` to disable URL state for the view.

## Code entry points

- [Shared data components](../apps/admin/src/common/data/index.ts), [shared tables](../apps/admin/src/common/table/index.ts), and [renderer registration](../apps/admin/src/config/form.ts)
- [Member accounts](../apps/admin/src/features/member/pages/member-accounts-page.tsx), [queue executions](../apps/admin/src/features/internal/queue/pages/queue-executions-page.tsx), and [CMS entry browser](../apps/admin/src/features/cms/form/module-entry-selector/module-entry-browser.tsx)
