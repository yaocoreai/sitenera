# Site settings

Use `/cms/sites` to manage defaults for the current site. Domains, themes, SEO, files, and custom fields share the site context.

1. Read site status, available languages, and the current revision with `cms-site/read`.
2. Check the source language, supported languages, and visitor language routing before saving. Routing changes affect public URLs and language-dependent content. The public site name, identifiers, and fields have their own settings. Use `cms-field` to read and write fixed site fields.
3. Submit the observed revision and preserve existing values in objects that require a complete payload. Reread the site and verify the corresponding public domain.
4. See [Site manifest](/llms/cms-manifests.txt) and [Visitor consent](/llms/cms-consent.txt) for those settings.
