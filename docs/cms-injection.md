# CMS Document Injections

## Description

`cms-injection` manages installation code and event subscriptions for public documents. Installation code is emitted at specified HTML positions; subscription code receives site events through `cms.subscribe`. Both belong to the same injection record.

## How It Works

The injection index is stored in `cms.site`, and code bodies in `cms.site.injection.{id}`. Records apply site-wide or to specific domains and are ordered by `sortOrder` and ID. List and single reads both return the index and the body. Updates and deletes require `expectedRevision`; deletion commits the index and body together.

Installation positions are `head-start`, `head-end`, `body-start`, and `body-end`. Installation code must consist of complete, properly nested HTML tags, allowing HTML void elements but no text outside tags. Admin also accepts valid bare JavaScript and wraps it in `<script>` on submission; Service validates HTML structure as well. The layout wraps subscription code in a script, so it should not include script tags.

`requiredConsent` can specify analytics, marketing, preferences, or data-sale purposes, and consent filtering applies to the entire record. Without a consent policy, unrestricted injections may still be emitted, while purpose-restricted injections are not. See [Consent](cms-consent.md) for geographic tiers and choices.

The site kernel provides `page_view`, `survey_submit`, and `chat_lead` events. Subscribers to the same event in one page kernel receive the same event object. The event and top level of `data` are frozen; `data` is only shallow-copied. Handlers registered later can receive events still in the recent-event buffer. Error pages retain the kernel but do not output third-party injections; valid previews do not load injections.

## Example

```js
cms.subscribe("survey_submit", function (event) {
  gtag("event", "generate_lead", { survey_id: event.data.surveyId });
});
```

Management endpoints under `/_/admin/cms-injection/` provide `list`, `get`, `create`, `update`, and `delete`.

## Notes

Code checks reject some unsuitable document insertions but are not a complete script security analysis. An optional iframe sandbox cannot directly access parent-page context; injections run directly in the page by default. The kernel does not install vendor scripts or create `dataLayer`. Installation code needing Google Consent Mode must read `cms.consent.mode` and call it before loading tags. After a consent change, an injection previously filtered by the server is emitted on the next page request if the new choice satisfies its purposes.

## Entry Points

- `packages/service/features/cms/injection/service.ts`, `markup.ts`: injection configuration, concurrency, and code validation.
- `packages/service/features/cms/injection/validator.ts`, `route.ts`: management requests and routes.
- `packages/platform/theme/document-injections.astro`: position-based injection output.
- `packages/platform/theme/cms-client.ts`, `consent-mode.ts`: browser events and consent signals.
- `apps/admin/src/features/cms/injections`: Admin injection UI.
