# Sign-in, identity, and installation

Admin `/login` signs in administrators. On an uninstalled deployment, `/install` initializes site configuration, CMS structure, and the first administrator.

## Initial installation

1. Read `data.installed` from `GET /_/public/install/status`. The response's `skipLogin` and `ops` describe the deployment. An installed deployment with `skipLogin` enabled can establish a session and return `user`, `session`, and a session cookie.
2. Call `POST /_/public/install/setting-ticket` with `{webOrigin: "<Service origin>"}`. Use `data.ticket` as a Bearer credential for `GET /_setting_` and use its `data` to build `theme` for setup. The ticket expires after five minutes. Once an administrator exists, this operation returns `409 install_already_configured`.
3. Call `POST /_/public/install/setup` with the required administrator `account`, `name`, and `password` and site settings including `siteName`, `defaultLocale`, and `defaultCurrency`. The password needs letters and digits. Providing `siteHost` creates a domain. A supplied theme must include a page module with an empty route prefix. The setting ticket is used only to read the theme.
4. A successful response includes the new administrator ID and `installed: true` in `data`. Reread installation status and verify site settings and sign-in.

## Sign-in and sessions

- Complete the `admin-login` challenge, then call `POST /_/public/admin-session/create` with `identifier`, `password`, and `verificationTicket`. The response supplies `data.user`, `data.session`, and a session cookie.
- Use `GET /_/public/admin-session/read`, `POST /_/public/admin-session/refresh`, and `DELETE /_/public/admin-session/delete` to read, refresh, and end the current browser session. Existing Agent tokens use the management APIs described in the index.

## Reset an administrator password

- For an email link, call `POST /_/public/admin-profile/password-request` with `{email}`. Submit the email's `credential` and the new `password` to `POST /_/public/admin-profile/password-reset`.
- For an email code, complete the human verification challenge, then call `POST /_/public/admin-profile/password-code` with `{email, verificationTicket}`. It returns `accepted: true` and a `challengeId` when available. Verify the code with `POST /_/public/challenge/verify` and `{challengeId, method: "email", code}`. Submit the returned ticket as `verificationTicket` along with `email` and the new `password` to password-reset.
- A successful reset returns `data.updated: true` and revokes existing sign-in sessions. Sign in with the new password. Acceptance of a reset request provides no evidence that the mailbox exists or received the message.
