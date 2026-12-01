# Admin page tools

Discover the current page scope and actions for mounted Form, Data, Table, Report, and other components. Use the exact discovered action name and its published `inputSchema`.

- With `window.CMSAgent`, call `admin_assistant_context` with `{ op: "read" }` for discovery or `{ op: "execute", scope, action, args }` for execution. Obtain a fresh challenge and ticket for each call.
- With the MCP bridge, use `admin_page_inspect({})` for discovery and `admin_page_call({ scope, action, args })` for execution. Read the result from `structuredContent`.

If the page lists `readActionCatalog`, call it in the current scope with a prefix such as `{ prefix: "form." }`. Pass `output.nextCursor` as `{ cursor }` for the next page. On `invalid_cursor`, restart with the original prefix and omit the cursor. Actions returned by the catalog can be executed with the same scope. Reinspect on `page_changed` or `action_contract_changed`.

If the page lists `readActions`, it can execute up to six previously discovered read-only actions in one call. Pass `{ calls: [{ action, args }] }` to read related information such as a Data view's applied filters and its Table's selected rows. If an item returns `batch_item_output_too_large`, narrow its arguments or read it separately.

For forms, start with `inspect` to read nested object, array, and tree field definitions. Use `fieldPath` and `nextFieldOffset` to continue larger branches. Pass the returned `draftRevision` when present and restart inspection on `draft_changed`. Open an object with `openNestedEditor` using its field and current draft revision. For arrays or trees, use `listNestedItems` to obtain the target's `itemRef` and include it in `openNestedEditor`. Continue listing with `nextOffset` as `offset`. To list a tree node's children, pass its `itemRef` as `parentRef`. A row marked `itemRefUnavailable: "item_ref_limit"` has a preview, and its path exceeds the reference limit. Rediscover the page after opening the editor. Use the active child form's revision when setting values, then inspect it again to verify the draft.

For reports, read the report's scope and revision with `inspect`. Use that revision with `readDataset` and pass the returned `nextOffset` as `offset` until complete. If the report changes, inspect it again and restart the read.

If a write times out or its result is uncertain, read the current page state or the operation receipt before repeating it.
