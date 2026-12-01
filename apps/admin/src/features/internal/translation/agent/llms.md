# Translation sources, results, and UI messages

Use `/internal/translation`, sources, and results to inspect progress, sources, scenes, and translations. Identify the audience, scene or group, source and target languages, and key. Source keys and translation result IDs serve different purposes.

- Read progress, source, and target results before manually updating, generating, or retrying. Generation may be asynchronous. Check progress and the result list.
- UI message scenes and content translations use separate scopes. Check references before updating or clearing a group. Reread it afterward and check the target language in Admin or on the affected page.

## Synchronize Admin UI scenes

1. Call `POST /_/admin/translation/catalog` for the target `locale`. Send each scene's `key`, source `checksum`, `context`, and optional local `stamp`.
2. `data.changedSources` lists scenes whose source or context needs synchronization. `data.states` reports existing work by scene key. `data.updates` contains changed `{stamp, texts}` by scene key. A null value clears the corresponding local translation record.
3. Call `POST /_/admin/translation/scenes` with the scenes that need synchronization. Each contains `key`, `context`, and `texts` indexed by message key. The result `{locale, submitted}` reports how many scenes were accepted. The request targets the Admin UI translation group and specified language. Query catalog again to verify work status and translation updates.
