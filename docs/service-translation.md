# Service Translation

## Description

`app.translation()` manages JSON source content and translations by key and language. The database stores records and translation work; individual reads use cache. Translation content is not stored in object storage.

## How It Works

Jobs supply the content key as context and manual generation accepts an optional `context`. Previous translations contribute only string paths still present in the source.

Use `setGroupLocales` to declare a group's source and target languages, then `submit` to register source content. Changes to the source or source language advance its version and register background work for outdated targets. Translation records retain origin, source version, and revision; progress distinguishes translated, expired, and untranslated targets. `get` can return an expired record, leaving the decision to fall back to the source to the caller. `getMany` reads several translation cache entries at once and queries the database for the misses. Source version and checksum are cached separately. `readCachedCurrent` returns a translation without a query when it matches that cached source version and checksum. A missing record or a changed version is read with `getManyWithSource`, which writes the source version and translation it loaded back to cache.

Groups can use monotonic `declarationRevision` values to reject stale or duplicate declarations. Cleanup preserves the last accepted revision and can protect a newer declaration from an older retirement request. Reconciliation resumes an interrupted cleanup before accepting newer declarations.

Historical source registration uses `submitIfMissing`, optionally guarded by a conditional write in the same database batch. Existing and concurrently saved sources retain their values and versions. CMS uses the guard to skip deleted or concurrently changed documents.

`put` writes an individual translation, checking the revision when `expectedRevision` is supplied and allowing overwrite when omitted. `delete` requires a revision and returns `false` for a mismatch or missing record. Translation changes register follow-up processing that background recovery retries on failure; source registration, language changes, and manual retry are also coordinated by background work. Removing a target language cancels queued work and allows work already running to finish during retention. Changing the source language invalidates in-flight work for the previous source language. The removal time is recorded when a target is removed; restoring it during the retention period reuses it, and a scheduled task cleans it up afterward in batches. Deletion checks the current source group, revision, and locale status. Scans continue while records or work remain for that retired locale. Failed work is not automatically retried indefinitely.

Migration `0007` adds an identifier for each delivery of translation follow-up work. Once a new delivery claims the record, a late completion or enqueue failure from the previous delivery cannot clear that claim. Existing claims survive the migration and become eligible for delivery again when their leases expire.

Source submissions validate supplied locales and template copies before updating the source. Source changes, supplied copies, and their follow-up records commit in the same transaction. If any copy fails to write, the transaction rolls back and the same submission can be retried. When concurrent submissions change a source, the one that loses the source revision check cannot replace the winning copies, even if both submitted the same source text. Copies must match the source group, version, and checksum.

Background work uses the `translation.translate` Agent. Workers renew the lease and verify the source version before each model request. New work for the same source and locale waits for an older attempt to complete or expire. Large objects and arrays are translated by field or slice, and every part must pass validation before saving. Structural changes or changes to protected literals fail validation and preserve prior translations. Synchronous generation returns a candidate for review.

Dynamic Admin labels are registered individually in `admin-ui-dynamic` with `admin.ui.` source keys. The lookup reads translations and task status together, including results saved during the request. Fixed scenes use the `admin-ui` group. Their batches use short numeric keys for model input, and valid messages can be saved before the rest pass. Retry processes remaining messages. Manual edits remain effective. The catalog returns translation revisions, source-checksum or context differences, and work state. A context-only update preserves source version and saved translations. Both paths register work for the requested locale. [Admin localization](admin-i18n.md)

The in-process cache for bulk reads expires after five minutes, even when an entry is frequently read. A read that started before a local write cannot repopulate that cache with a stale value.

Translation statistics groups stopped work by language and failure reason. Restarting preserves the retry history. **Resume pending translations** registers missing published forms, reopens stopped work, and dispatches jobs as concurrency slots become available. To retry a specific target, send `{ "key": "...", "locale": "ja-jp" }` to `POST /_/admin/translation/retry`. This leaves form registration untouched. The configured provider's credit limits still apply.

`translation.reconcile` scans every five minutes by default. Model failures back off for 5, 15, and 60 minutes. A fourth failure preserves the reason until manual recovery. Jobs waiting to retry a failed queue delivery leave model capacity available. Synchronous generation and background jobs submit numbered visible text from recognized CMS rich text. Link labels and image descriptions can be translated. Destinations, node IDs, formatting, and code come from the source. Product specification checks include micrometers, percentages, and force per unit width.

Survey publish, edit, close, and delete write a pending synchronization record together with the published state. `survey.translation.reconcile` retries from the latest definition or retires a removed source and retries business cache invalidation. Cached form data carries the publication generation, so late older fills are ignored. Previously published forms and historical CMS documents use their respective reconciliation tasks.

If the AI provider or Agent is disabled or unconfigured, work releases its model concurrency slot and waits for recovery without consuming model-failure retries. Admin can resume waiting tasks early. A work revision upgrade can reopen obsolete invalid JSON, structural or protected literal failures, and insufficient concurrent credit. Current translations, active jobs, and operator-stopped work are preserved. A restart at the same revision preserves the retry count.

## Example

```ts
const translation = await app.translation();
await translation.setGroupLocales({
  groupKey: "site",
  sourceLocale: "en",
  locales: ["fr"],
});
await translation.submit("site", "cms.link.example", { title: "Harbor" }, [
  { locale: "fr", value: { title: "Port" } },
]);
```

Management endpoints under `/_/admin/translation/` provide source, translation, progress, update, and synchronous generation operations.

## Notes

Large translations are not cached in full and are read from the database. Prefix matching is case-sensitive and matches the beginning of the string; include the trailing dot when restricting a hierarchy.

### CMS save intents and locale drafts

Saving layouts, templates, page bodies, and asset text atomically registers a translation intent for the saved revision. CMS responds after its content commit. `cms.content-translation.reconcile` runs every minute and retries pending intents, including theme catalog loads that exceed the shared ten-second request and body-read budget. A newer save supersedes its older intent. Source writes and their eligibility checks run in the same transaction. Copies fill missing target translations and preserve translations already written on a retry. The historical `0004_translation_source_intents` migration preserves older intent tokens, revisions, states, and checksums.

Creating a page locale can initialize its draft from automatic translations. It checks the source body and template before saving and reports conflicts on concurrent changes. Public rendering continues using automatic translations and source fallback until the first locale save. The historical `0002_cms_page_locale_drafts` migration preserves the published state of existing locale pages.

## Entry Points

- `packages/service/common/translation/contracts.ts`, `service.ts`: interfaces, source content, results, and cache.
- `packages/service/common/translation/background.ts`, `work.ts`, `recovery.ts`: background work and recovery.
- `packages/service/common/translation/generate.ts`, `ui.ts`: synchronous generation and UI text.
- `packages/service/common/translation/route.ts`, `tables.ts`: management endpoints and database tables.

Public translation reads use the database and caches without opening a queue. Queue access is deferred until work is dispatched. Single-item retry checks the source checksum and version. If a current CMS translation is incomplete, keep its approved fields, complete the missing fields in the translation editor, and save against the existing revision. A successful save advances the locale's release version and makes affected pages rebuild their Payload.

The default reconciliation cadence is five minutes. Model failures back off by 5, 15, then 60 minutes. After the fourth failure, the task records the failure for manual recovery. Disabled or unconfigured AI releases model concurrency without consuming failure attempts and resumes through reconciliation once available. The translation overview can expedite dispatch checks without resetting earlier model failure attempts.
