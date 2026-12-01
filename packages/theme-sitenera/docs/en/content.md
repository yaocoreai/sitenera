---
title: From one announcement to a news section
description: Use two announcements to learn how pages, modules, fields, and templates work together.
---

A homepage and an About page usually have one address each. A news section needs to accommodate the next story whenever it arrives. Start with a short company announcement and another with a noticeably longer headline. They help you see which parts belong to each story and which changes should be shared.

## Decide what is unique and what repeats

Open Modules (`/cms/modules`) and find a news or article module supported by your theme. Give each entry its own title, summary, cover, and body. Put the shared listing and detail structure in templates. Use page-specific sections for one-off content.

If the active theme only provides a general page module, use it to practice with one page. Then choose a theme that provides a news section, or add the relevant module and template to your existing theme.

## Publish two test announcements

1. Create the entries in the module list. Add a title, path, body, and cover for each, and confirm both entries are enabled.
2. Open Themes (`/cms/themes`) and edit the news detail template. Check how its sections use entry fields. Preview the short and long headlines.
3. Save your work, open the public news listing, and follow both links. Look for two different titles and stories using the same detail structure.
4. Change one shared section, such as a contact prompt below the story, and check both pages again. If only one changes, verify whether you edited the shared template or the individual page.

## Check three things after publishing

- **An item is missing from the list**: Check its enabled state, category, and the module and filters used by the list.
- **The detail page has the wrong title or image**: Check the field binding, theme, and locale.
- **Visitors see an older version**: Confirm the public theme, URL, and locale, then use the [delivery guide](/en/docs/delivery/) to check publication and cache state.

Next, [add another language](/en/docs/localization/) or [verify a contact inquiry](/en/docs/inquiries/).

Once the section is active, use the [editorial handbook](/en/docs/editorial/) to publish, correct, and retire stories.

For field design, category lists, and public queries, see the [content modeling reference](/en/docs/modeling/).
