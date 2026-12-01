# Storage, directories, and uploads

Use `/internal/storage` to browse mounts and objects. Storage backs the CMS asset library.

1. Read runtime and mount information and locate the object by browsing its directory. Verify the mount, path, entry ID, and version before saving, copying, renaming, or deleting.
2. Use the upload workflow below, then reread the storage entry. Register or reference business assets through the [CMS asset library](/llms/cms-assets.txt).
3. Request individual or batch read URLs before downloading and observe their expiration. Directory and object deletions can affect referencing assets. Check the directory and public content afterward.

The `directory-rename` response includes `storageKey`, `mountKey`, the new directory `path`, and `affectedCount`. It updates logical paths for the directory and its descendants. An existing directory with identical source and destination paths can return `affectedCount: 0`.

## Upload sessions

1. Request a ticket with `POST /_/admin/storage/upload-ticket-issue`. Send `data.token` as `ticket` to `POST /_/public/storage/upload-create`, together with `logicalPath`, `sizeBytes`, and the applicable mount, visibility, or media type.
2. Save the returned `data.id` and `data.sessionKey`. For a single upload, send the file directly using `data.upload.url`, `method`, and optional `headers`.
3. For multipart upload, split the file at `data.upload.partSize`. Use `nextPartNumbers` and `uploadedParts` from `GET /_/public/storage/upload-status` to identify missing parts. Signatures come from `data.upload.parts` or `POST /_/public/storage/upload-sign`. Each has `partNumber`, `method: "PUT"`, `url`, and optional `headers`. Submit the signed headers and keep the response `ETag` for every part.
4. Call `POST /_/public/storage/upload-complete` with `id` and `sessionKey`. For multipart uploads, include the complete `parts: [{partNumber, etag}]` list, including parts already uploaded. Use the original parameters for upload-resume or the session credentials for upload-abort. The completion result returns the storage entry. Use its ID for follow-up reads.
