---
title: Studio walkthrough · deliver a company website
description: Turn a client brief into pages, a reusable news template, a contact form, and a handover checklist.
---

## Break the brief into four deliverables

Suppose the client needs a homepage, an About page, company news, and a Contact page. Agree on who writes the copy, how often news will be published, and who receives inquiries. Bring one real announcement, an approved cover image, and a test message. Use them to check the whole workflow.

- The homepage and About page each have a public address.
- News repeats. Use a module for fields such as title, summary, cover, and body, and a shared template for its detail pages.
- The Contact page needs a collection form you can test.
- If the client serves multiple languages, include locale navigation and translation checks in the handover.

## Give the client a news section they can maintain

Use the [quickstart](/en/docs/quickstart/) to run a test site, then use the [theme editor](/en/docs/themes/) to assemble the layout and news template. If the theme offers a news or article module, create two sample announcements with different title lengths. Confirm that each list item opens the correct detail page. Then change the shared template once and check both pages.

The handover test is simple: the client’s designated administrator signs in and publishes another announcement. Show which fields affect this entry and which settings change every page using the shared template.

## Check the handover together

| Deliverable | What to verify with the client |
| --- | --- |
| Website and news | The client can publish a test announcement. Home, listing, and detail pages work on a phone. |
| Contact entry point | Send a [test inquiry](/en/docs/inquiries/) from the public page and confirm the person responsible can find it. |
| Languages and SEO | Open public URLs and check the switcher, titles, descriptions, and sitemap. |
| Operations | Record the production hostname, deployment target, backup location, and owner. Agree on how to verify a later change. |

## Hand over admin access and automation credentials

A site deployment currently has one administrator account. Agree who keeps that account, who publishes routine changes, and who handles recovery. If the client requires separate editor logins, approvals, or independent permissions, confirm the requirement and agree on the external editorial process during discovery.

Review the account details and active sessions with the client in Profile (`/account/profile`). On Credentials (`/account/credentials`), record the purpose and owner of each automation token you keep. Delete any temporary handover tokens that are no longer needed. Confirm the client can still sign in and perform a read-only check using the automation credential they hold. See [Admin assistant and AI workflows](/en/docs/automation/#hand-over-and-revoke-agent-tokens).

Use a draft theme when the client requests a redesign. When adding markets, continue with [localization](/en/docs/localization/).
