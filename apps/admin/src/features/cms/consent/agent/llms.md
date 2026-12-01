# Visitor consent

Use `/cms/sites?view=consent` to manage the site's consent policy. `GET /_/admin/cms-consent/read` returns `{siteId, revision, consent}`. The consent value is null or an object with policy references, a version, and a lifetime in days. The public site determines `opt-in`, `opt-out`, or `open` by visitor location.

Send the complete `consent` to `PATCH /_/admin/cms-consent/update`. For an existing record, send the observed revision as `expectedRevision`. Omit it on the first write. Send `consent: null` to clear the policy. The revision prevents concurrent overwrites. Browsers use `consent.version` to decide whether earlier consent remains valid.

- `consentPolicy` is required. `cookiePolicy` is optional. Both use CMS entry references such as `{"reference":"module.page","id":"consent"}`. Substitute the actual entry ID.
- Send positive integers for `maxAgeDays` and `version`. The first saved policy starts at version 1. Content changes increment the version. To request consent again without a content change, submit the current version plus one.

Read back the version and references, then verify the prompt, policy links, and analytics behavior on the public site with the appropriate region and browser consent state. See [Site injections](/llms/cms-injections.txt).
