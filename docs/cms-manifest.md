# CMS Manifest

## Description

`cms-manifest` manages the site's single Web App Manifest template. Public rendering uses only an active template; the management list is empty when no template exists.

## How It Works

The template is stored in private configuration key `cms.site.manifest`, not separately by domain or language. `manifestJson` must be a JSON object. New templates default to `active`; updates can preserve or change status. Creation, update, and deletion require a site; duplicate creation or version conflicts fail.

The management list accepts `siteId`, `domainId`, and `status` but currently does not filter by them. Returned `siteId` and `id` are `site`, and `domainId` is `null`. See [CMS Payload](cms-payload.md) for public handling of `/manifest.webmanifest` and `/browserconfig.xml`.

## Example

Open Site → Site → Manifest in Admin to edit the site’s Web App Manifest.

```text
GET    /_/admin/cms-manifest/list
POST   /_/admin/cms-manifest/create
PATCH  /_/admin/cms-manifest/update
DELETE /_/admin/cms-manifest/delete
```

Updates and deletes require the current `expectedRevision`. The validator defines parameter shapes.

## Entry Points

- `packages/service/features/cms/manifest/service.ts`: single template and configuration revisions.
- `packages/service/features/cms/manifest/validator.ts`, `route.ts`: management requests and routes.
- `apps/admin/src/features/cms/manifests`: Admin management UI.
