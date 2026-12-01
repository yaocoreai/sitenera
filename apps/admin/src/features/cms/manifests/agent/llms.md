# Web Manifest

Use `/cms/sites?view=manifest` to manage a single Web Manifest for the site. `GET /_/admin/cms-manifest/list` returns an empty array or one record with `id` and `siteId` set to `site` and `domainId` set to null. The current list implementation ignores declared filters.

If the list is empty, call `POST /_/admin/cms-manifest/create` with a `manifestJson` object and optional `remark` and `status` fields. A second create conflicts. The response includes the configuration and its revision. Once active, verify `/manifest.webmanifest` at the public domain root, including its `application/manifest+json` response and icon URLs. The same configuration supplies `/browserconfig.xml`.

The current update and delete operations require a UUID `templateId`, while reads and creation return the ID `site`. Submitting that ID to `PATCH /_/admin/cms-manifest/update` or `DELETE /_/admin/cms-manifest/delete` fails request validation with `400 invalid_input` for `templateId`.
