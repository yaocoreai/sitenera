# CMS Site Files

## Description

`cms-file` maps text, file assets, or external links to internal paths. Administrators manage mappings; public reads match host and path. See [CMS Payload](cms-payload.md) for the full public-page branch order.

## How It Works

Records are stored in `cms_files`. An empty `domainId` applies site-wide; otherwise the record applies only to the specified domain. A domain-specific record takes precedence over a site-wide record at the same path. Records are not language-specific, and creation and updates save `active` status. Updates and deletes require `expectedRevision`.

Content can be text, an `asset.file` reference, or an absolute HTTP(S) external link. Text and file assets require `contentType`; external links result in browser redirects. `/robots.txt` accepts text only; reserved sitemap, Web App Manifest, and browserconfig paths cannot be occupied.

Public pages read site files by host and path. Development uses the first independent domain in saved order, while production matches the request host. Referenced domains and assets are subject to deletion restrictions.

## Usage

Management routes `/_/admin/cms-file/{list,create,update,delete}` use GET, POST, PATCH, and DELETE respectively. `POST /_/admin/cms-file/resolve` returns found records by file id for form display, at most 100 ids at a time. See `validator.ts` for request fields.

## Notes

Public reads continue to use existing paths; stricter path-character checks run on writes. Admin editing requires the public path to start with /, such as / or /aaa. Public pages return text and file content, while external links return 302. Platform restricts remote file-read addresses. Deleting a site file, or moving it so the original domain no longer serves it, clears that domain's IndexNow key association.

## Entry Points

- `packages/service/features/cms/file/service.ts`: file mapping.
- `packages/service/features/cms/file/validator.ts`, `route.ts`: management requests.
- `packages/service/features/cms/tables.ts`: site-file table.
- `apps/admin/src/features/cms/files`: Admin management UI.
