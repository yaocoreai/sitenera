# Email configuration

Use `/internal/email` to manage the SMTP account for the current Service. `GET /_/admin/email/overview` returns send statistics and purposes. `GET /_/admin/email/read` returns the configuration and version. Read and save responses can include the SMTP password. Keep those values out of logs and operation reports. An unconfigured account returns `404 email_not_found`. An unreadable configuration can return `409 email_account_invalid` with `error.details.draft`.

Save the complete account with `PATCH /_/admin/email/update`. Supply `host`, `port`, `security: "tls"`, `username`, `password`, `from.email`, and `from.name`. The configuration is saved privately and the response includes the account and version. Changes can affect verification codes, password recovery, and site notifications.

`POST /_/admin/email/test` sends a real email using the saved account. Supply `to`, `subject`, and `text`. The response `data.id` is the receipt ID. Confirm delivery in the target mailbox. A deployment without SMTP transport returns `503 email_transport_unavailable`.
