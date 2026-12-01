# Site file management

A site file maps a public path to text, an uploaded asset, or a URL. A record without a `domainId` applies site-wide. A record with a `domainId` applies only to that domain and takes precedence over a site-wide record for the same path. URL records return a 302 redirect. Text and readable file assets return their contents.

## Read

- Use `GET /_/admin/cms-file/list` with an optional `siteId` query parameter. Match existing records by path and domain, then capture the target `id` and `revision`.
- Use `GET /_/admin/cms-domain/list` to find a configured domain ID.
- If the record IDs are known, send `{ids: [...], siteId?}` to `POST /_/admin/cms-file/resolve`. The result contains the found records. Missing IDs are omitted.

## Write

- Create a record with `POST /_/admin/cms-file/create`. The JSON body requires `path` and `content` and accepts optional `siteId`, `domainId`, and `contentType`. Example content values include `{"type":"text","text":"Hello"}` and `{"type":"url","url":"https://example.com/file.txt"}`.
- Update a record with `PATCH /_/admin/cms-file/update`. Include `siteFileId`, the observed `expectedRevision`, and the fields to change. Omitted fields retain their values. Use `domainId: null` to make a record site-wide.
- Delete a record with `DELETE /_/admin/cms-file/delete`. Include `siteFileId` and `expectedRevision` in the JSON body.

After a 409 response, reread the record and verify the target before retrying. After creation or update, use resolve to check the path, domain, content, and revision, then request the path on the target domain. After deletion, verify that resolve omits the record and that any site-wide record for the same path serves as the fallback.
