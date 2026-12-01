---
title: Editorial handbook · publish, correct, and retire a story
description: Prepare an article, verify the live result, and handle corrections or old URLs.
---

**Conclusion: a save confirms the content write. The public URL confirms which edition readers receive.** For news pages covered by static publication, a background job prepares the new HTML. The recommended VPS deployment stores it in the local publication directory. Superseded warm work stops, and the current release can remain available until its replacement is ready. Deduplication, superseded work, and anonymous probes are covered in the [verification report](/en/docs/verification/).

## Prepare the article

1. Open the news or article module supported by your theme in Modules (`/cms/modules`). Create an entry and fill in the title, summary, cover, and body. Select a category and confirm that its listing is where you expect the story to appear.
2. Review the image in Assets (`/cms/assets`). Display titles and alternative text are separate fields. Describe what the image communicates instead of relying on a filename.
3. Assign the public path and check the title, summary, and search description. Preview the news listing and detail page, including the long headline and cover on a phone.
4. For a multilingual launch, verify each target locale. The public page may fall back to source text while an up-to-date translation is unavailable. Treat each launch URL as a separate check.

## Verify the result as a reader

After publishing, use a visitor window to check the **list, detail page, and locale URL**. Follow the article link from the list. Confirm the headline and body, then check media, search metadata, and the canonical address. For static delivery, note when the public page shows the new version.

| What you see | Check next |
| --- | --- |
| The entry exists in admin but the list omits it | Enabled state, category, and the listing's module and filters |
| Preview is correct but visitors see old content | Published theme, public URL, locale, and [static release state](/en/docs/delivery/) |
| A target locale shows source copy | Translation availability for the current source, and the locale resolved from the URL |
| The image is visible in admin but fails publicly | Public asset address and which asset the page references |

## Correct, move, or retire a story

- **Correct the story in place**: Keep the URL when possible. Identify affected translations, then verify each public address and listing after publishing. Add a visible correction note when readers need that context.
- **Move the story**: In Redirects (`/cms/redirects`), map the old internal path to the new internal path for the appropriate hostname. Verify the old link, its final destination, and existing links from the news listing.
- **Retire the story**: If the URL uses versioned static delivery, have the operator disable static delivery for that URL first and verify that it uses the normal request path. Then disable the entry, check the list and old URL, and review navigation for stale links. Confirm that a visitor can no longer read the article.

Review the [news section exercise](/en/docs/content/) for the difference between fields and templates, or use [SEO and search performance](/en/docs/growth/) to check how readers find the section.

See [assets, cover images, and downloads](/en/docs/media/) for a worked media upload and verification.

To add reader discussion to an article, see [comments and administration](/en/docs/comments/).
