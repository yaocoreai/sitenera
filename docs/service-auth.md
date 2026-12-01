# Service Sessions

## Description

`app.auth()` provides common access- and refresh-credential mechanisms. Guests, members, and administrators have separate accounts, sessions, and login use cases; credentials are not interchangeable across audiences. Admin Agent tokens also authenticate the administrator audience.

## How It Works

Access-credential principals are cached server-side for 15 minutes; refresh-credential hashes are stored in the audience's session table for 30 days. A cache hit does not query the account table, so account-state changes may not be reflected until expiry. Refresh and login check current state, and refresh does not extend the original session expiry.

Browsers use `{APP_NAME}_{audience}_access` and `{APP_NAME}_{audience}_refresh` cookies. Bearer requests use only the access credential and do not fall back to cookies. Without Bearer, middleware checks the access cookie and uses the refresh cookie when needed. Browser login responses do not return plaintext credentials; `clientType` `app`, `ios`, or `android` also receives tokens. Cookies use `SameSite=Lax`, so cross-site calls should not rely on them.

Administrator and member login checks account, password, and slider ticket; guests create separate accounts and sessions. Logout, revocation, and password changes handle affected sessions and access caches. Cache deletion failure does not roll back revocation, so old access credentials may remain usable until expiry. Agent tokens start with `agt-`, are cached, and are shown in plaintext only at creation. Each token stores an editable remark. Deletion or cache clearing invalidates them; multiple instances need shared cache. The `admin` audience runs Agent then administrator session authentication.

Password hashes do not depend on `APP_KEY`, while session and Agent token digests do; replacing the key invalidates existing credentials. Accounts can be associated by normalized email without merging passwords. See [Challenges](service-challenge.md).

## Usage

Public login uses `POST /_/public/member-session/create` or `POST /_/public/admin-session/create`; administrator Agent token creation uses `POST /_/admin/admin-agent/create`, and the remark uses `PATCH /_/admin/admin-agent/update`. The admin icon is `GET /_/public/admin/icon` and the name is `GET /_/public/admin/name`; both call the site service. When the site has no name, the response is Sitenera. See the corresponding validators for fields. Handlers read the principal from `ctx.state.auth` and `requirePrincipal`.

## Notes

Empty-database installation creates the first administrator and site. The installation endpoint does not issue a session; without skip-login, sign-in is required afterward, and installation does not run again. The site has that one administrator account. Administrator login only opens a session and does not revoke existing sessions, so several browsers can stay signed in together. Skip-login uses the same device id for every browser, so replacing sessions for that device would sign out a browser that is already open. With `ADMIN_SKIP_LOGIN`, the installed site's installation-status endpoint can issue a session for the earliest enabled administrator. See [Environment Variables](environment.md). With `SERVICE_REMOTE_PROXY`, the same endpoint returns `ops: true`.

### Shared browser identity

Use `GET /_/public/admin-session/read` for the Admin session and `GET /_/public/identity/read` for the public identity and its guest and member flags. Public identity reads can recognize a valid refresh credential without issuing credentials. Account creation and password changes use their routes and their explicit verification inputs, including `currentPassword` where declared. See [Admin API](admin-api.md) and [browser sessions](../packages/service/common/auth/browser-session.ts).

Agent manuals served by deployed Admin use `Cache-Control: private, no-store`. See the [Admin Agent protocol](admin-agent.md) for document token verification and browser tickets. The public identity route is registered in [Service authentication routes](../packages/service/common/auth/route.ts).

## Entry Points

- `packages/service/common/auth`: credentials, cookies, middleware, and principals.
- `packages/service/features/guest`, `member`, `admin`: audience accounts and sessions.
- `packages/service/features/admin/agent`: Agent tokens.
- `packages/service/features/admin/icon`: the admin public icon and name.
- `packages/service/features/member/identity.ts`: email identity association.
- `packages/service/app/middlewares.ts`: audience authentication chain.
