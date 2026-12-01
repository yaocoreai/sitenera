# Payments, reconciliation, and providers

Use `/internal/payment` and its checkouts, charges, refunds, subscriptions, webhooks, operations, and settings views. Verify test or live mode and the account before investigating records.

1. Locate the record through the relevant list, statistics, and status. For reconciliation, inspect failed notifications, failed publications, and operation records to locate the failed step.
2. Notification and publication retries address their respective stages. Verify the target ID and status, then reread the failure list and business object. Use the correct object and environment for cancellation.
3. Read provider settings before updating or testing. Changes can affect future payments. Verify mode and account and use object IDs from that environment.

Payment statistics are split by test and live mode. Trends use a separate date range. Failed notification and publication lists aggregate the current Service and accept only the `page` parameter. `total` counts that failure list and `hasNext` indicates another page.

## Filter payment records

The six payment record lists expose `setFilters({ id?, account?, mode?, status?, reconciliation? })`. Omitted fields retain their values. Clear `id` or `account` with an empty string and clear enum filters with `all`. Use status values from the live tool schema. Reconciliation applies only to checkout and subscription lists. Success returns `requestedFilters` and `requestedPage: 1`. Lists and status counts share the filters.

Reread the tool scope and call `inspect({})` to verify filters, page, and loading state. A ready result with `total: 0` confirms no matches. Read row keys with the table tool, then call `readRecord({ recordId })`. If filters changed the URL, read from the new scope. Pagination and detail dialogs can be handled in the next turn.

## Trace business notifications

1. In the checkout list, call `readRecord({ recordId })` with a current row key. Verify mode, provider account, and checkout status. All six lists support this action. Amounts use the currency's minor unit.
2. Call `openDetails({ recordId })` with the checkout ID. From the overview, first use `selectFailureTab({ tab })` with `notifications` or `publications`. Find a row with `checkoutId` using `inspect({})`, then open details with that row's own ID.
3. Reread tool scope after opening the dialog. Its `inspect({})` returns current-page events, publication states, delivery counts, and `revision`. Use `readDeliveries({ revision, eventIndex, offset, limit })` for delivery states and attempts. Continue using `nextOffset`. If the tool returns `notifications_changed`, inspect again. For a failed delivery, find its `deliveryId` in the result.
4. `GET /_/admin/payment/notification-list` accepts `checkoutId`, `page` (default 1), and either `deliveryId` or `jobId`. The two optional IDs are mutually exclusive. The result is `{ items, page, hasNext }`. Items include payment object ID, transition version, event name, creation time, and nullable `publication` and `event`. A delivery ID selects its parent event, which can contain other deliveries.

## Update provider settings

1. Use `GET /_/admin/payment/driver-list` to find `key`, `version`, `fields`, `values`, and `secretsSet` for the driver. Fields declare keys and types. Existing secrets are indicated only by `secretsSet`.
2. Send `{driver, version, values}` to `PATCH /_/admin/payment/driver-update`. Supply only registered fields to change. Omitted values are preserved. An empty secret value preserves the secret and null removes it. Use booleans for switches and declared option values for selectors.
3. Success returns `204 No Content`. Reread driver settings and version and, when needed, use `POST /_/admin/payment/driver-test` to verify the resolved `accountId` and `mode`.

Checkout, charge, refund, subscription, webhook, and operation lists return `{ items, total, page, pageSize, pageCount }`. Common fields include `id`, `driver`, `account`, `mode`, `status`, `created_at`, and `updated_at`.

| List | Key fields |
| --- | --- |
| Checkouts | `provider_checkout_id`, `subject_kind`, `subject_id`, `reference_kind`, `reference_id`, `amount`, `currency`, `reconcile_error`. |
| Charges | `checkout_id`, `provider_charge_id`, `amount`, `currency`, `refunded_amount`, `refund_reserved`. |
| Refunds | `charge_id`, `provider_refund_id`, `amount`, `currency`. |
| Subscriptions | `checkout_id`, `provider_subscription_id`, `cancel_at_period_end`, `trial_end`, `current_period_end`, `reconcile_at`, `reconcile_error`. |
| Operations | `kind`, `object_id`, `provider_idempotency_key`, `retry_until`, `actor`, `error`. |
| Webhooks | `provider_event_id`, `event_type`, `error`. |
