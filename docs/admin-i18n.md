# Admin localization

Admin uses English source messages and Service translations. The Vite build includes a source manifest. The browser displays available translations, falls back to English, and applies new translations as batches arrive. Admin UI language is independent of public-site content and publishing.

## Fixed messages

| API | Use |
| --- | --- |
| `useT()` and `t("...")` | Reactive strings for buttons, headings, hints, and accessible names |
| `<T>...</T>` | JSX containing text and meaningful variables. Keep links, icons, and other components outside the message |
| `msg("...")` | Mark text in configuration or navigation for resolution by a reactive renderer later |

```tsx
import { T, useT } from "@admin/common/i18n";

export function EntrySummary({ count }: { count: number }) {
  const t = useT();
  return (
    <section aria-label={t("Entry summary")}>
      <h2><T>Entries</T></h2>
      <p>{t("Total entries: {count}", { count })}</p>
    </section>
  );
}
```

Use complete English phrases or sentences with named placeholders. Pass literal messages for static extraction. Mark option maps at their definition with `msg()`, then resolve them at render time. The extractor does not follow variable references into configuration. Translation results captured during module initialization do not react to updates.

## Scenes and message IDs

The Vite plugin scans Admin source and emits `virtual:i18n-manifest` with `admin-ui.*` scene keys, checksums, and context. Message IDs are the first 12 hex characters of SHA-256 over trimmed English source text. Identical source in a scene shares an ID and the extractor checks collisions. Source edits change the ID and moving a file can change its scene key. Update `descriptions.ts` for additional context. A context-only update keeps existing translations and informs future generation.

## Language changes and progressive updates

- A first visit starts in English. Admin restores an explicit language selection from local storage on later visits. Date and time displays follow the selected Admin language.
- Before authentication, Admin uses English. After authentication, it can use cached translations for the current Service origin and locale. The language menu reports syncing, waiting, retrying, failed, and offline states.
- `POST /_/admin/translation/catalog` reads translation deltas and task status using scene checksums, context, and cached stamps. `POST /_/admin/translation/scenes` submits changed or untranslated scenes in batches for the selected locale.
- Shared UI and the current page take priority. The current page can poll active scenes while background work continues. Partial results update their messages immediately.
- Failed batches back off independently. Regular polling follows active work, and a full reconciliation or reopening a page rechecks completed work. Offline mode keeps cached results and resumes synchronization on reconnection.

Same-origin tabs share the language preference. Cache entries are scoped by Service origin and locale. Writes merge changed scenes. Returning to a tab or language can pick up newer scenes saved by another tab.

## Runtime labels

Use `UiTextProvider` or `ExactUiTextProvider` for runtime UI labels such as Theme settings and CMS field definitions. Use exact matching for full Theme source strings. User-edited content follows its own translation workflow.

`POST /_/admin/translation/ui` reads existing translations and task status, registers missing labels, and polls active work. Runtime sources use the `admin-ui-dynamic` group and `admin.ui.` key prefix. Components share translations for the same locale. An open page, return to foreground, or network recovery can recheck missing labels and register missing tasks again.

## Verify and diagnose

```bash
npm run i18n:check --prefix apps/admin
```

For one untranslated static message, check its marker, scene, Service result, and reactive rendering. For a partially translated page, check the target locale, task state, and subsequent catalog responses. For missing Theme or CMS labels, check the provider's source set and the `translation/ui` response.

## Code entry points

- [Vite extraction](../apps/admin/scripts/i18n/vite.ts), [Admin localization API](../apps/admin/src/common/i18n/index.ts), and [scene synchronization](../apps/admin/src/common/i18n/sync.ts)
- [Locale selector](../apps/admin/src/common/shell/admin-locale.tsx) and [Service controller](../packages/service/common/translation/controller.ts)
