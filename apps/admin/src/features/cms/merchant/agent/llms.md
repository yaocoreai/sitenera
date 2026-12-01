# Merchant product feeds

Use `/cms/seo?view=settings&section=merchant` for product feeds. Use `GET /_/admin/cms-merchant/list` for existing configuration and `GET /_/admin/cms-module/list` to find an active product module that supports pages.

1. Read the module's feed template with `GET /_/admin/cms-merchant/read?moduleId=<id>`. The response data includes `moduleId`, `moduleKey`, `moduleName`, public `path`, and template `content`.
2. Send `{moduleId, content}` to `PATCH /_/admin/cms-merchant/save`. Content is a complete mapping from attribute names to template strings. It must contain `id`, `title`, `description`, `link`, `image_link`, `price`, and `availability`. Attribute names start with a lowercase letter and may include lowercase letters, digits, and underscores. Values are nonempty strings of up to 2,000 characters. Reread the module's feed after saving.
3. Download the feed for a domain and locale with `GET /_/admin/cms-merchant/export?moduleId=<id>&domainId=<id>&locale=<locale>`. Success returns XML with `application/xml; charset=utf-8` and a filename in `Content-Disposition`. Check product fields, public URLs, and language. Errors use the Service error format.
4. Delete the module's feed configuration with `DELETE /_/admin/cms-merchant/delete?moduleId=<id>`. Verify the configuration and public feed path. Module entries remain accessible through the CMS entry API.
