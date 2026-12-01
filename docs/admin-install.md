# Admin installation

The Admin wizard initializes one site and its first administrator through the public site's HTTP API. Service owns installation state and CMS initialization. Platform exposes the active theme definition through `/_setting_`.

## Start installation

Start the public site and Admin with the target database and its migrations in place. Admin uses the first `SERVICE_ORIGINS` entry. Allow the Admin Origin on the public site and configure `THEME_KEY` to issue theme tickets. See [Deployment](deployment.md), [Commands](commands.md), and [Environment variables](environment.md).

Open Admin at `http://localhost:3001` by default. An uninstalled system opens `/install`.

1. Enter the site name, source language, default currency, and hostname. Choose path or domain locale routing. Initially the source locale is the only supported language.
2. Enter the administrator's account, name, and password, with an optional email. The password must be 8 to 256 characters and contain both English letters and digits.
3. Submit and wait for initialization. Admin rereads status and typically opens `/login`. With `ADMIN_SKIP_LOGIN` and a valid session, it opens `/dashboard`.

## Installation status and routes

An administrator record determines `installed`. Status also returns `skipLogin` and `ops`. When skip-login is enabled on an installed system, Service can establish a session for an active administrator, set a session cookie, and return `user` and `session`. The route guard and session bootstrap share the initial status request. Failures show a retry screen. Protected routes wait for session checks and preserve the requested destination when redirecting to sign-in.

| Method and public-site path | Purpose |
| --- | --- |
| `GET /_/public/install/status` | Read setup and session bootstrap status |
| `POST /_/public/install/setting-ticket` | Issue a 300-second pre-install ticket for the public-site `webOrigin` |
| `GET /_setting_` | Read the active theme with `Authorization: Bearer <ticket>` |
| `POST /_/public/install/setup` | Submit administrator, site, and theme data and receive the administrator and `installed: true` |

## Theme and initialization

`package.name` and optional `package.install` can prefill the wizard. Manual entry still works if prefill fails. Theme prefill is sent to the browser, so it should contain demo values only. Enter the actual administrator password during setup.

On submit, Admin requests a new ticket, reads the theme, and converts site fields, modules, module fields, and template seeds into `theme`. The first explicit page module with `routePrefix: ""` serves `/` and requires a default template. Service accepts optional `theme` and `siteHost`, while the wizard requires a valid theme and hostname. Service defaults to path-based locales and creates a supplied domain with the standalone domain strategy.

Service validates site input, conditionally inserts the first administrator, creates the site, and registers translation sources. It seeds consent, SEO and robots.txt, Web App Manifest, `/llms.txt`, default injections, and example redirects. It creates the initial theme, applies supplied module and field definitions, creates missing templates and the home page, and refreshes the public cache.

## Failures and retry

- The status request times out after 20 seconds, including the time to read its response. If it fails, check the API origin, CORS, and database connectivity, then select **Try again**.
- A missing theme key returns `503 theme_key_missing`. An invalid theme should be checked for the home module and default template.
- A failed initialization compensates for records and cache entries created by that attempt, including the first administrator. Retry after cleanup.
- An existing administrator causes `409 install_already_configured` on ticket or setup. Admin refreshes status to recover from another window completing setup or a lost successful response.

## Code entry points

- [Installation guard](../apps/admin/src/app/installation/installation-boundary.tsx), [route rules](../apps/admin/src/app/installation/route.ts), [wizard](../apps/admin/src/features/install/components/install-form.tsx), and [Admin requests](../apps/admin/src/features/install/lib/install-api.ts)
- [Service routes](../packages/service/features/install/route.ts), [installation use case](../packages/service/features/install/service.ts), and [Theme settings route](../packages/platform/theme/pages/_setting_.astro)
