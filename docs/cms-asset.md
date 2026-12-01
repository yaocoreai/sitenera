# CMS Assets

## Description

`cms-asset` manages files, external resources, embeds, and custom links referenced by content. It provides source browsing, directories, metadata, upload tickets, and resolution by id. See [Object Storage](service-storage.md) for underlying object operations.

## How It Works

Sources, virtual directories, and resource extensions are stored in CMS tables. The first source listing provisions built-in sources for storage, external URLs, site links, YouTube, Vimeo, Spotify, and SoundCloud. The storage source uses the `asset` mount; custom links belong to the `site-link` source and are not stored files.

Storage browsing defaults to the current directory; `includeSubfolders` broadens the scope. The storage capability issues upload tickets; after upload, `storage-ensure` registers the storage entry as a CMS asset. Updating or deleting a storage asset checks both the CMS extension revision and the storage entry's update time.

Nonempty directories cannot be deleted. Assets referenced by meta properties or metadata cannot be deleted; file assets referenced by site files cannot be disabled. Public references resolve only available targets. `POST /_/admin/cms-asset/resolve` resolves CMS asset or storage IDs and returns preview addresses when a public delivery path exists.

## Usage

`POST /_/admin/cms-asset/upload-ticket-issue` issues an upload ticket; after upload, call `POST /_/admin/cms-asset/storage-ensure` to register the asset. `GET /_/admin/cms-asset/source-count` returns the asset total across every source with subfolders included and no filters, without listing directories or files. See `route.ts` for source browsing and other management routes.

## Notes

Image `alt` is stored separately from display `title`. Nonempty alternative text is registered as translation source; the title and delivery settings are not translated. Storage files without a public delivery path can still be moved or copied, but cannot be link targets that require a public address.

## Entry Points

- `packages/service/features/cms/asset/service.ts`: sources, directories, resources, and reference checks.
- `packages/service/features/cms/asset/providers.ts`: built-in sources and resource addresses.
- `packages/service/features/cms/asset/validator.ts`, `route.ts`: management requests and routes.
- `apps/admin/src/features/cms/assets`: Admin asset UI.
