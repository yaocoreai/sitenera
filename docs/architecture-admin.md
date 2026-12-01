# Admin Architecture

Admin is an independent DDD static application that accesses Service through public-site HTTP `/_/*`. It associates with Service only through that interface and does not share domain implementations. It holds no database connection or server-side secrets, does not import Platform, Service, or Theme source, and is excluded from the public-site artifact. See [Architecture](architecture.md) for the overall request flow.

## Organization

`apps/admin/src/app` composes the application, routes, and shell; `api` wraps requests; `common` provides shared UI, forms, and authentication; `features` contains business pages. Fixed reference data such as countries and languages is bundled in `enums`. The application registers UI text and stores the selected language locally; `apps/admin/DESIGN.md` describes Admin appearance.

Top-level `features` cover administrators, analytics, chat, CMS, comments, dashboard, guests, installation, internal operations, members, and surveys; CMS subdirectories share one context. Cross-context access uses the other context's `public.ts` and the `admin/login` and `install` entry points. Shared JSON form and list controls and CMS value types are registered by value type in `apps/admin/src/config/form.ts`; extension implementations stay in their own features. Saves and reads use the values on the public-site API; columns and encoding are decided by Service. An individual `AppForm` may receive form-specific controls through `controls`. See the [development skill](../.agents/skills/development/SKILL.md) for dependency rules.

See [Admin UI](admin-ui.md), [Forms](admin-form.md), [Data views](admin-data.md), and [Tables](admin-table.md) for shared UI contracts.

## Localization

The Admin Vite plugin extracts fixed English text by scene. Service supplies translations for requested languages. Shared UI and the current page take priority, and translations replace source messages as they arrive. Theme and CMS runtime labels use a dedicated endpoint. See [Admin localization](admin-i18n.md).

## Requests and Sessions

Admin development and builds use the first `SERVICE_ORIGINS` entry as the public-site address, defaulting to `http://localhost:3000`. Installation and authentication state determine routing to installation, login, or authenticated UI; unauthorized responses clear the local session. `ADMIN_SKIP_LOGIN` is handled by the public site; see [Environment Variables](environment.md). When installation status reports `ops`, the site icon at the top left shows an OPS mark at its bottom-right corner, with a danger background and white text. The mark's top-right and bottom-left corners are square.

The theme editor uses the public site's settings and preview endpoints for definitions and previews, with tickets issued by Service. Theme text and Admin UI text have separate translation entry points; the account credentials page provides Agent tokens, editable remarks, and OPS access configuration.

Client HTTP requests use the API contract and credentials described in [Admin API](admin-api.md). The initial installation state and retry flow are covered in [Admin installation](admin-install.md).

## Agent documentation and actions

The Admin document process serves `/llms.txt` and the feature guides, including generated Service contracts. Deployed guides require an Agent token. The signed-in assistant uses live page scope and explicitly registered actions. See [Admin Agent](admin-agent.md).

## Entry Points

- `apps/admin/src/app`: application, routes, and shell.
- `apps/admin/src/api`: public-site API client.
- `apps/admin/src/common`, `features`: shared capabilities and business pages.
- `apps/admin/src/config/form.ts`: cross-module form and list configuration.
- `apps/admin/package.json`: Admin development and build commands.
