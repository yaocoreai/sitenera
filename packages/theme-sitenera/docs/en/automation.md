---
title: Admin assistant and AI workflows
description: Draft and review content, inspect the current page, and verify changes in the admin.
---

**The Admin assistant works in the current page context. Translation and SEO use dedicated agents.** Provider settings select the model connection. Each feature handles saving and publication. The [AI technical reference](/en/docs/service-ai/) covers registered agents and output validation.

## Start from the page you are working on

Sign in and open the floating assistant. Select the site, module, or entries first, then describe the task. Integrated screens can provide the current filters, selected records, and available actions. The account's permissions still apply.

Try a small request such as “Review this product's title, summary, and public URL, and suggest edits.” If the assistant fills a form, review the proposed fields before saving. Check the actual record and public page after saving.

## Match the workflow to the task

| Task | Where to start | What to verify |
| --- | --- | --- |
| Draft entries and SEO copy | Entry editor or SEO workspace | Check specifications, facts, titles, and descriptions before saving |
| Generate a translation | [Localization and AI](/en/docs/localization/) | Review the current translation and open its public URL |
| Answer a visitor question | [Support chat and inquiries](/en/docs/inquiries/) | Ask about a published product and check the answer and source links |
| Diagnose a search traffic drop | [SEO and site analytics](/en/docs/growth/) | Check the time ranges, search landing pages, and current CMS settings |

Test the provider and model using AI settings (`/internal/ai`), then assign models to the appropriate agents. Model usage and fees depend on the provider and your configuration.

Developers can use the authorized entry points on the credentials page (`/account/credentials`) to let external agents read capability guides and call management APIs. Protect every Agent token as an administrator credential. Verify write outcomes in the stored site records.

## Hand over and revoke Agent tokens

1. Create a token in Credentials (`/account/credentials`) for a named purpose, such as “Staging content checks.” The form asks for the current administrator password. Copy the token into the team's approved secret store while it is visible.
2. Start with a [read-only API check](/en/docs/reference/) in the intended environment. Verify the public Service origin and authentication before enabling automation writes.
3. Use a separate token for each integration so it can be identified and revoked independently. Names and remarks describe the purpose. The credential still authenticates as the administrator.
4. When you retire an integration or discover an exposed token, delete the corresponding token in Credentials. Verify that the old client no longer authenticates and that integrations you intend to keep still work.

For feature development, see [assistant actions and operation receipts](/en/docs/admin-agent/) for page integration.
