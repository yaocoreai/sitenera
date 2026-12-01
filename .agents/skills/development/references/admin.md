# Admin

Read `docs/architecture-admin.md` and the actual entry points first. Admin is a completely independent project: a purely static application on a separate port, excluded from the public-site build and Platform composition, with no database or server-side secrets. It does not import Platform, Service, or Theme source. Platform exposes Service at the public site's `/_/*`; Admin calls it only over HTTP. Internally, `features` depend on `common` / `api`, while `common` does not import `features`.

Module registration follows Service. Each top-level `features` directory is a bounded context; CMS subdirectories all belong to CMS. `apps/admin/src/app` assembles routes and providers. Across contexts, use only the other's exported public entry point `public.ts` (and `admin/login` and `install`), not its `lib`, `data`, `store`, `components`, or `hooks`.

CMS types remain open; any module may register extensions through factories. Shared controls, list cells, and CMS value types are registered in `apps/admin/src/config/form.ts`. CMS extensions only add value types to this configuration; implementation stays in its own feature, without a second shared registration system. Removing a contract and its import must remove references from shared forms and lists. An individual `AppForm` may pass extra form-specific controls through `controls`. Do not put non-CMS module implementation in `features/cms`.

Appearance constraints are in `apps/admin/DESIGN.md`, written in English and applicable only to Admin. Read it before adding or changing page, layout, or component appearance; use only the shells, `@admin/common/ui` components, and tokens already there. If it disagrees with `app/styles/theme.css` or `common/ui`, code prevails and DESIGN.md must be corrected. Public-site Theme does not use this specification.

See `apps/admin/package.json` for Admin commands; run its `build:standalone` after UI changes. Verify affected flows in a browser when changing pages, routes, or client state.
