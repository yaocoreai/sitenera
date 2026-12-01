# Service Email

## Description

`app.email()` sends mail using a private SMTP account and counts successful sends by purpose. The sender comes from account configuration; the caller supplies recipients, subject, and body.

## How It Works

The account is stored in private configuration `email.account`, including server, TLS, username, authorization code, and sender. The account is checked when opening the capability and on each send; at least `text` or `html` is required. Once the transport accepts the message, the successful count for `purpose` is recorded. A counting failure does not change the successful receipt, avoiding duplicate sends by callers.

Standalone and containers send through SMTP; Workers do not open SMTP directly. With remote proxy enabled, the remote email capability sends and retains the account and success counts. Admin supports reading, updating, test sending, and purpose statistics.

## Example

```ts
const email = await app.email();
const receipt = await email.send({
  purpose: "survey.admin",
  to: { email: "person@example.com" },
  subject: "Subject",
  text: "Body",
});
```

### Cloudflare Email Sending

Workers use the `EMAIL` binding under `env.cloudflare` and the `EMAIL_FROM` sender. In remote proxy mode, the remote deployment sends mail and owns the counters. Admin uses the server-reported `type` to display Worker binding readiness and sender or the SMTP account settings. Test messages use the current deployment's transport. [Environment variables](environment.md)


## Entry Points

- `packages/service/common/email/capability.ts`: account loading and transport selection.
- `packages/service/common/email/service.ts`, `usage.ts`: send validation and counting.
- `packages/service/common/email/route.ts`: Admin account and test APIs.
- `packages/platform/email`: SMTP and remote transport.
