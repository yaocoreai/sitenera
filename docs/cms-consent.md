# CMS Consent

## Description

`cms-consent` reads and updates the site's consent policy, managing policy references and versions. Visitor text comes from the theme consent section. That section renders only when it is placed in the layout layers slot. Geographic results and consent choices jointly determine prompts and analytics permission.

## How It Works

Consent is stored in private configuration `cms.site.consent`, including a required consent-policy reference, optional cookie-policy reference, policy version, and retention days. The configuration revision controls concurrent writes; the `version` inside the content determines when visitors must confirm again. A content change advances the policy version by one. Submitting the same content with `version` set to the current version plus one also advances it, and visitors who already chose must choose again. Any other number is not stored as the policy version. Submitting `null` saves empty consent without deleting the configuration key.

The site API can also submit consent. The separate consent API updates only consent configuration and does not advance the site revision. HTTP updates invalidate consent hot data and page-document cache.

Public rendering passes Geo results to `consentVisit`, which distinguishes prior consent, opt-out, and direct collection and supplies prompt and analytics decisions to Theme. Unknown countries require prior consent; Switzerland uses opt-out, and Canada depends on province. Without a valid policy, opt-out regions cannot collect first either. The theme consent section uses the decision, consent cookie, and section text. The add-component list always draws the bar. Its "Show in preview" switch defaults to on and applies only to the editor page canvas; turning it off hides the bar there. Live pages ignore the switch. Max width defaults to 512px, and a narrower screen still shrinks the bar to fit. A normal address opened with a ticket still uses the visit decision.

## Usage

Manage policy links, retention and the consent version in Admin under Site → Site → Consent.

Management endpoints are `GET /_/admin/cms-consent/read` and `PATCH /_/admin/cms-consent/update`. On the first update, when no configuration record exists, `expectedRevision` may be omitted. See the validator for fields.

## Notes

A visitor's valid choice also filters purpose-restricted [document injections](cms-injection.md). When no choice exists, `consentVisit` decides which purposes are allowed; consent policy configuration does not itself store the country list.

## Entry Points

- `packages/service/features/cms/consent/service.ts`: configuration reads and writes and policy versioning.
- `packages/service/features/cms/consent/visit.ts`: geographic tiers and visit decisions.
- `packages/service/features/cms/consent/controller.ts`, `route.ts`: management API and cache invalidation.
- `packages/platform/theme/consent/contract.ts`: decides whether the banner is shown and assembles its data.
- `packages/platform/theme/consent/messages.ts`: section message keys.
- `packages/platform/theme/consent/choice.client.ts`: writes the choice into cookies.
