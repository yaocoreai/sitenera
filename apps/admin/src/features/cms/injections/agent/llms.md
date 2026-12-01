# Site injections

Use `/cms/injections` to manage HTML injections for public pages. List rules with `GET /_/admin/cms-injection/list`, then send the record ID as `injectionId` to `GET /_/admin/cms-injection/get` to read snippets, status, and revision.

Supply `snippets` and `requiredConsent` on creation. Set `domainId: null` for the whole site or use the target domain ID. Each snippet has `placement` and `code` fields. Code must use complete, properly nested HTML tags. All listed consent purposes must be satisfied. An empty array adds no consent requirement. Public pages apply active rules in `sortOrder`. See [Visitor consent](/llms/cms-consent.txt).

Send `injectionId` and the latest `expectedRevision` for updates and deletions. Updates preserve omitted fields and replace any supplied `snippets`, `subscriptions`, or `requiredConsent` list. Verify the saved scope and status, then check the public site on the target and comparison domains with different consent states.
