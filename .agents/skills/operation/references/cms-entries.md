# Create and verify a CMS entry

Choose the method the user requested. Otherwise use the available method that fits the task. These examples use the Tag model and the local environment. Check the target module and its field contract before writing.

## Browser UI

Open the module's entry list and choose **Create entry**. Check the basic fields and status, then open **Properties** and fill in **Title**. Submit once. Confirm the success message and look for the title and status in the list. If the first page does not show it, search or filter by title before retrying. This workflow uses the signed-in Admin session and needs no Agent key.

## CMSAgent

Use a signed-in Admin tab and a supported [page Agent transport](browser-transports.md). With direct browser calls, wait for CMSAgent v2 to mount after navigation. Create a fresh challenge and exchange it for a one-time ticket for each discovery or action call. Use the same tab and exact tool arguments. The Agent key stays in the selected local environment file.

Discover the page actions and open the create panel with the published action, typically `openCreate`. Discover again after opening the panel and after switching to **Properties**. Inspect the active form, set the title using its current `draftRevision`, then inspect again before calling `createEntry` with the latest draft revision.

An `accepted` result may mean the entry exists while the properties are still saving. Poll `readOperation` with the returned operation ID until the result settles. If the entry was saved but its properties were not, continue with that entry ID. After the panel closes, discover the list actions again, use the table's `inspect` to get the visible row keys, then read the matching row with `readRows`. Verify the same entry ID, title, and status.

A local HTTP 500 during challenge creation or Agent-key authentication can indicate missing Service database migrations. Record the request ID and have the local maintainer check the Service logs and migration status before retrying.

## Agent Key API

Read the current `cms-entries` Admin guide and confirm the API contracts using the [skill entrypoint](../SKILL.md). The operation IDs below can be passed to `node scripts/api.mjs call dev <operation-id> -` with the JSON request on stdin. Run it from the directory containing `SKILL.md`, or pass the script's absolute path. In a repository checkout, the script is under `.agents/skills/operation`.

1. Confirm the model and its fields with `get_admin_cms-entry_schema`. Send `{"query":{"moduleId":"MODULE_ID"}}`. Tag is a model module with a text property named `title`.
2. Create the base entry with `post_admin_cms-entry_create`. Send `{"body":{"moduleId":"MODULE_ID","status":"active"}}`. Use the intended status and retain the returned `data.id`. Omit `page` for a model. The create endpoint does not take the custom title.
3. Read the new entry's property owner with `get_admin_cms-field_read`. Send `{"query":{"ownerType":"siteModuleEntry","ownerId":"ENTRY_ID"}}`. Use the returned `data.revision` as the expected revision for the property save.
4. Save the title separately with `post_admin_cms-field_save`. For example, if the property read returned revision 1, send `{"body":{"ownerType":"siteModuleEntry","ownerId":"ENTRY_ID","expectedRevision":1,"values":{"title":"Mint by the Sea"}}}`. Read the same property owner again to verify `data.fields.title`. If the property save fails, resume from the existing entry ID and re-read the property revision before retrying. If creation itself is uncertain, check current state before creating anything again.
5. Verify list visibility with `get_admin_cms-entry_list`, for example `{"query":{"moduleId":"MODULE_ID","page":1,"pageSize":100}}`. Find the returned entry ID in `data.items` and check its `display` and `status`. Follow pagination if the ID is absent from the first page. Default ordering can put the new entry after older records, even when the create request includes `placement: "first"`.
6. To verify the title through search, call `post_admin_cms-entry_query` with `{"body":{"moduleId":"MODULE_ID","keyword":"Mint by the Sea","fieldKeys":["title"],"page":1,"pageSize":10}}`. Check `data.items` for the same ID and confirm `fields.title` and `status`. A title match by itself is insufficient because titles can repeat.
