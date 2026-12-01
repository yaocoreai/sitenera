# Manage CMS entries

An entry belongs to a content module. A page-backed entry has both an entry ID and a page ID. Check the site, module, and target record before changing it.

## Explain what the operator sees

- **Which entries did I select?** Read the current page context. Use `selection.total` and the titles in `selection.entries`, which represent the selection across pages. If `selection.truncated` is true, give the total and say the list is partial. An open editor is separate from the selection. If a title is missing, use the entry ID or look up the displayed row without changing selection.
- **Did my title save?** Read the latest operation receipt with `readOperation`. When the question refers to the last save, use the receipt's entry ID even if different rows remain selected. For a create operation, check the properties stage separately from the basic entry. An accepted request, a pending property save, or a changed value in the draft does not establish that the title was persisted. After confirming the property save, use `readStoredEntry({ entryId })` to quote the persisted display title. If no relevant receipt or persisted title is available, explain what could not be confirmed.
- **Why is an enabled entry missing from the public site?** Use the open entry or a single selected entry when the question refers to "this entry". Ask which entry the operator means if the target is ambiguous. Check `module.hasOwnPages` first. Model entries such as Tags have no standalone public URL. They appear only where the public theme or page uses them, subject to visibility and rendering rules. For page-backed entries, compare module status and visibility, entry status, and the linked page's status and path. Check the published theme, relevant domain and locale, and actual public response if available. Distinguish a missing standalone page from a missing item in a list. State which conditions were verified and which still need checking.

## Work in the Admin assistant

1. Read the current page actions. Use `openCreate` to open a new entry, or `openEditor({ entryId })` for an existing entry in this module. Opening an editor only prepares a draft.
2. Discover the current tabs and form. Use the tab tool to switch between `basic`, `properties`, and `seo` when available. Inspect the active form after switching. Supply the latest `draftRevision` to `setValues` and change only fields the user asked to edit. Set visibility-controlling fields separately and read again. Use the visible editor to complete fields without a writable tool. An open nested field editor can expose its own draft tools. Those changes belong to the parent draft.
3. Call the visible business operation after the user asks to submit. `createEntry` can create the record and then save prepared properties separately. `saveEntry` updates basics, `saveProperties` updates custom properties, and `saveSeo` writes SEO settings and changed locales for the page.
4. Use `readOperation({ operationId })` to check a receipt. Without an ID, it returns the latest operation on this page, including attempts from the form button. Use `recent: true` to find a previous ID. `partial` can mean the entry was created while its properties still need to be saved. If the editor closed before the property write began, the receipt reports `not_submitted` for properties. Use the returned entry ID to continue. If creation is unverified, check the entry list before submitting again.
5. The create panel closes after the entry and its submitted properties are saved, provided there are no additional unsaved edits. For a draft with only basic information, the entry write completes the create operation. Rediscover the list actions after the panel closes. If the receipt is `accepted`, check it again for the property result. If it is `partial`, keep the existing entry and use its Properties tab to resolve the remaining save. A property conflict refreshes the stored revision and preserves the draft for a new explicit submission.

Select entries before calling `openBatchUpdate`. Pass the selection version from `context.selection.version`. In the batch sheet, change the required fields and call `applyBatchUpdate` when asked. The user confirms the scope in Admin. If the result is partial, check the completed records, the failed record's saved stages, and the remaining count before opening a new batch for the remaining changes.

## Choose resources for an entry draft

Use the resource field's `inspect` and `openPicker` actions for CMS assets, module entries or links. Read the active picker, list eligible candidates and use its current `selectionRevision` to set and apply the selection. Module entry pickers can retain selections across pages. Asset searches and page or source changes clear the current selection. After a picker closes, re-read the parent draft to verify the reference.

In a link editor, the inner picker updates the link draft. Apply the outer link dialog to update the field or editor. Editors use the captured insertion position and reject a changed document. For storage files that still need CMS Asset registration, use `registerAndApply` after the user requests registration, wait for Admin confirmation and inspect the operation receipt before retrying. Only save the entry after the user asks to commit the draft.

## Locate entries through the API

1. Use `GET /_/admin/cms-module/list` to locate the module.
2. Use `GET /_/admin/cms-entry/schema?moduleId=<id>` to read module fields.
3. Use `GET /_/admin/cms-entry/list?moduleId=<id>` to browse pages, or `POST /_/admin/cms-entry/query` with `moduleId`, `keyword`, `page`, and `pageSize` to search.
4. Use `GET /_/admin/cms-entry/read?entryId=<id>` to read the target, its revision, status, and page settings.

## Write and verify entries through the API

- `POST /_/admin/cms-entry/create` takes `moduleId`, optional `parentEntryId`, `remark`, and `status`. For a page-backed module, supply `page.routeKey` and `page.templateKey`. For a model module, omit `page`. Status defaults to `active`. Set it to `inactive` when preparing content for later activation.
- `PATCH /_/admin/cms-entry/update` takes `entryId`, `expectedRevision`, and the changed fields. An active entry's public availability also depends on its module, page, and published theme.
- `POST /_/admin/cms-entry/copy` takes the source `entryId` and returns the new entry. Use the new ID and revision for follow-up operations.
- `POST /_/admin/cms-entry/reorder` takes `moduleId`, `entryId`, `direction`, and the adjacent anchor. Include the parent or category list scope when applicable. Check the returned `saved` flag and read the same list scope again.
- `DELETE /_/admin/cms-entry/delete` takes `entryId` and `expectedRevision`.

Read the latest entry before responding to a revision conflict. Verify successful writes with the entry ID. For SEO, use the entry's page ID. See [Manage SEO](/llms/cms-seo.txt).

## Update custom properties through the API

1. Use `GET /_/admin/cms-field/read?ownerType=siteModuleEntry&ownerId=<entryId>` to read stored default-language values and the revision.
2. Use `POST /_/admin/cms-field/save` with `ownerType: "siteModuleEntry"`, `ownerId` set to the entry ID, the current `expectedRevision`, and a `values` object keyed by property name.
3. Read the same property owner to verify values. Before changing the entry or its page afterward, read the entry's latest revision.
