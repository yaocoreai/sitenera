# Architecture

Sitenera's public site combines Platform, Service, and a replaceable theme. Service and Admin are separate DDD projects. They stay decoupled and associate only through the public site's HTTP interface. `packages/platform/theme` is the platform theme contract any theme can use. `packages/theme-lite` follows Shopify theme architecture and must implement that contract. The public site can run on a standalone Node server, in containers, or on Cloudflare Workers. See [Deployment](deployment.md) and [Environment Variables](environment.md) for configuration.

## Responsibilities and Dependencies

- `apps/sitenera` is the public-site composition root. It registers the Service runtime and theme manifest and obtains page data before rendering.
- `packages/platform` provides the runtime, drivers, and schema. It does not import Service or Admin, and it does not compose Admin. Only `packages/platform/theme` may reference `@theme`, which loads the theme selected by `THEME_DIR`. That directory is the platform theme contract. Any theme that implements the contract uses it for public rendering, slots, reference resolution, settings, and preview. CMS types there are `any`.
- `packages/service` is an independent DDD project. It provides business APIs and background tasks and uses Platform capabilities for storage and other infrastructure. It associates with Admin only through HTTP `/_/*` and does not import Theme or Admin. See [Service Architecture](architecture-service.md).
- `packages/theme-lite` follows Shopify theme architecture: layout, templates, sections, snippets, assets, and schema. It is replaceable and customizable, must implement the platform theme contract, and does not access the database or environment variables directly. At build time, `THEME_DIR` selects another theme under `packages` that contains `manifest.ts`; that theme follows the same contract. See [Theme Architecture](architecture-theme.md).
- `apps/admin` is an independent DDD application. It does not share implementations with Service and associates with it only through the public site's HTTP `/_/*`. It does not import the other three components' source or enter the public-site build. See [Admin Architecture](architecture-admin.md).

Service is organized into business contexts. Other contexts call use cases through that context's root `service.ts`; Admin uses `public.ts` across contexts. Service CMS types are registered in `packages/service/app/cms.ts`, and Admin's shared forms and lists are configured in `apps/admin/src/config/form.ts`. Site content is stored by the service and is not bidirectionally synchronized with repository content files.

The same value type names run through all three sides, and the three sides do not import one another's implementations. Admin supplies an editor for each type. Service decides storage for each type and the value exchanged on read and write. Theme renders the values already present in public data. Columns, spellings, and values read back for each type are in [Model Fields](cms-field.md).

## Request Flow

`apps/sitenera/astro.config.mjs` injects visitor pages, `/_/*`, `/_setting_`, and `/_preview_`. On a public page cache miss, Platform calls `public.cms-page.get` through the Service runtime and adapts the returned data for Theme. See [Public Payload](cms-payload.md). Public HTTP requests and in-process calls enter the same route execution chain; Admin calls over HTTP.

Theme settings and preview endpoints first verify the relevant tickets; a failed check renders the theme error page. Previews can use unsaved edits. Platform supplies database, cache, queue, object storage, and other drivers for the selected runtime. See [Service](service.md) and [Deployment](deployment.md) for remote proxy and deployment differences.

The Theme workbench reuses public rendering with theme mocks and can export static artifacts into `deploy/demo/`. Production output excludes the Demo project and theme mocks. [Theme Demo](theme-demo.md)

## Where to Start

| Task | Documentation | Main location |
| --- | --- | --- |
| Public page data | [Public Payload](cms-payload.md) | `packages/service/features/cms/page` |
| Page templates and styling | [Theme Architecture](architecture-theme.md) | `packages/theme-lite` or the selected theme |
| Business APIs | [Service Architecture](architecture-service.md), [Routes](service-route.md) | `packages/service` |
| Admin application | [Admin Architecture](architecture-admin.md) | `apps/admin` |
| Drivers and deployment | [Service](service.md), [Deployment](deployment.md) | `packages/platform`, `apps/sitenera` |
| Site content and forms | [Admin API](admin-api.md) | Public-site management APIs |

## Entry Points

- `apps/sitenera/astro.config.mjs`: selects build target and theme and injects routes.
- `apps/sitenera/src/boot.ts`: registers the runtime, theme manifest, and background loop.
- `packages/platform/theme`: platform theme contract, page entry points, and cache.
- `packages/service/app`: composition of capabilities, routes, CMS, and background tasks.
- `apps/admin/src/app`: Admin application and routes.

The Node production entry point can use its registered geographic capability during the first full-page cache lookup. A hit returns HTML directly. Page re-rendering and sitemap reads use Service within the same Node process. APIs, previews, storage routes, Workers, and remote proxy requests use the Service registered through Astro.
