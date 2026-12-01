# Service Object Storage

## Description

`app.storage()` provides object reads and writes, multipart uploads, and signed URLs. Separate services manage directories and upload sessions using the database. Object storage holds files; configuration, translations, and meta-property content remain in the database.

## How It Works

Standalone and containers default to an S3 client. Workers use the `STORAGE` R2 binding. `SERVICE_REMOTE_PROXY` accesses storage through the remote bridge. Standalone can start development S3 with `npm run dev:s3`.

For direct disk writes on Node.js, set `STORAGE_DRIVER=filesystem` and `STORAGE_DIR=/absolute/path/to/storage`. Give the Node.js process write access to this private directory and keep it outside the public assets directory. Mount persistent storage for containers, and share the same directory across replicas that serve one site. Configure `APP_KEY` and put the browser-facing service URL first in `SERVICE_ORIGINS`; include the Admin origin for cross-origin uploads. The Admin uses the existing upload sessions, and Node.js streams signed PUT requests to disk. Downloads and deletion use the existing Service routes. Development suites skip S3rver in filesystem mode. Copy existing objects with their original keys before switching drivers. See [Environment Variables](environment.md) for addresses, credentials, and upload secrets.

`createStorageCatalog` manages objects and logical directories, and `createStorageUploadSessions` manages upload sessions and parts. Upload tickets are cached. Clients create a session, obtain signatures, upload, and call completion. Completion checks object size and, when `checksumSha256` is supplied, rereads content to calculate its digest. Upload signatures bind the expected byte count. Background jobs clean expired uploads and failed physical deletions.

Resuming a pending session issues a new session key and invalidates the old one. Multipart completion combines the object before final size and digest verification, so a failed check does not imply parts remain available for another completion. Failed cleanup of expired sessions marks them `cleanup_pending` for retry.

Public content can be accessed through delivery paths; authorized reads use signed URLs. With `STORAGE_ORIGIN`, public-page file addresses can point to a public storage origin. Site-origin read routes impose attachment, CSP, and other restrictions on executable content.

Local `dev:cloudflare` receives signed uploads through the same site development entry and streams them into the simulated R2 bucket, overriding remote S3 upload targets without accessing the remote bucket. Permits bind the size, object key, and multipart target using purpose-separated HMAC signatures; the receiver is unavailable in production. `ops:cloudflare` still connects to the actual remote service and uploads directly through the R2 S3 API; bucket CORS must allow the local Admin origin.

## Usage

Public routes under `/_/public/storage/` include `content`, `read`, and `upload-*`; Admin routes provide directories, upload tickets, and signed reads. The public site calls the `content` route in-process with `/storage/{delivery path}` as `deliveryPath` and returns the file directly, without a redirect. See [CMS Assets](cms-asset.md) for CMS registration.

## Notes

Cloudflare browsers upload directly using presigned URLs for the R2 S3 API; no upload Worker is required. R2 presigned uploads must use the S3 API endpoint, not `r2.dev` or a public custom domain.  The public site uses its R2 binding for object access and multipart management, and `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION=auto`, plus the `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` secrets for upload signing. Keep the bucket private. CORS must allow PUT from the Admin origin, the `content-type`, `if-none-match`, and `x-amz-meta-*` headers, and expose ETag. Public and authorized reads use Service APIs, or a public delivery origin for a bucket containing only public files.

## Entry Points

- `packages/platform/storage/index.ts`: S3, R2, and remote driver selection.
- `packages/service/common/storage/catalog.ts`, `upload-session.ts`: directories and upload sessions.
- `packages/service/common/storage/route.ts`, `background.ts`: APIs and cleanup jobs.
- `apps/sitenera/src/service/pages/storage/[...path].ts`, `storage-site.ts`: calls the public read in-process for `/storage/{delivery path}` and returns the content directly.
- `apps/sitenera/scripts/s3.ts`: local development object storage.

- `packages/platform/storage/s3-upload-signature.ts`: S3 API upload signing for Workers.
- `packages/platform/storage/r2-local.ts`: Local simulated-bucket upload permits and streaming receiver used by the same site development entry.

The storage overview sums active objects. Capacity outside the safe integer range is unavailable while object and upload-session counts remain readable. State and storage-instance filters apply to upload session lists. MySQL migration `0011` rebuilds object keys and related generated index columns using binary comparison to preserve exact paths and support composite catalog indexes.
