---
title: Publish an announcement in a second language
description: Configure a locale URL, review one translation, and check that readers see the current version.
---

**Conclusion: a locale URL, a saved translation, and a public release have separate states.** The Japanese URL can respond before matching copy is available, using source text in the meantime. For a Workers locale enrolled in translation publication, saving a translation can leave the current release live while a background job prepares the next version. Tests passed for retaining the public baseline and recovering from dispatch failure. [Verification report](/en/docs/verification/)

Suppose your announcement is written in English and you want Japanese readers to see the same story in their language. Pick one short, already-published article. Your goal is a working Japanese URL, a reviewed translation, and a language switcher that takes readers to the equivalent story.

## Make the Japanese URL available

In Site settings (`/cms/sites`), confirm your source locale and add Japanese under **Supported locales**. The source locale is where you author the original text. The form locks it after site creation.

With path routing, the same hostname serves Japanese under a prefix such as `/ja-jp`. With domain routing, assign Japanese to its independent domain in Domains (`/cms/domains`). Open both public URLs to verify the hostname and page. An available Japanese URL can still show source text while it waits for a matching translation.

## Save the source and check the translation

1. Open AI settings (`/internal/ai`) and configure an enabled provider. For compatible endpoints, use the API address supplied by the provider. Use **Test** to check the model, then assign the provider and model to the translation agent (`translation.translate`).
2. Open the announcement and save the source content from the editor's **Publish** panel. Saving registers content for translation. Where applicable, look at the **Theme**, **Template**, and **Page** translation entries separately.
3. Check progress in the translation overview (`/internal/translation`) and inspect the Japanese text in the results view (`/internal/translation/results`). Review company names, figures, product terminology, and links.
4. If you edit the source again, check that the translation matches the current revision. An older translation may still exist even if the changed paragraph is waiting for an update.

## Separate source, translation, and public release

Suppose an event moves from May 10 to May 17. Save the new date in the source article, then check the three points below. If you still see May 10, trace back to the first point where the update is missing.

| Where to check | What to verify |
| --- | --- |
| Source article editor | Reopen the saved article and confirm May 17 |
| Japanese translation results | Check that the result matches the current source. Keep reviewed fields and fill in missing ones |
| Anonymous visit to the public Japanese page | Confirm the URL and locale, then look for the new date in the article and search description |

On Workers locales enrolled in translation publication, the current public release can remain live after a translation is saved, while the background publication job prepares its replacement. A new language without a matching translation can show source content. For a manually edited page locale, public rendering continues to use automatic translations or source fallback until its first save. Record whether you are looking at editorial preview, the translation result, or the public URL.

## Check what a visitor actually sees

Go to the source article and switch to Japanese. Confirm that you reach the same story. Read its title, body, navigation, and search description. Before launch, update a recognizable line of text and verify that the new version reaches the Japanese URL.

| Symptom | Check first |
| --- | --- |
| The Japanese URL is unavailable or shows another locale | Supported locales, the path prefix, or language assignment on the independent domain |
| The title is Japanese but the body or header is still English | Find the untranslated layer. Entry fields, page sections, shared templates, and the layout can have separate translations. |
| Progress is missing or has stalled | Provider test, translation agent configuration, content save status, and queue errors |
| The admin shows the new translation but visitors see old copy | The resolved locale and URL, and whether that URL still serves an older static release |

For a statically delivered page, check the public release with the [delivery and performance guide](/en/docs/delivery/). If your markets use separate hostnames, continue with [sites and domains](/en/docs/domains/).
