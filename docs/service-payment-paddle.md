# Paddle Payments

## Description

The Paddle driver supports one-time payments, monthly or yearly subscriptions, free trials, immediate or end-of-period cancellation, and partial or full refunds initiated by the business. Paddle is the merchant of record, and checkout prices are created tax-inclusive. The business decides refund eligibility; the payment admin provides refund queries.

## How It Works

Approve the checkout domain and configure the default payment link in Paddle. In payment settings, configure the notification destination ID, approved checkout page URL, client-side token, tax category, API key, and notification signing secret from the same merchant and environment. The checkout page must be an HTTPS URL without a query string or fragment. The client token may be public; the API key and signing secret must remain secret. The connection test checks whether the API credentials can access the configured notification destination; the client token and signing secret still require an actual sandbox transaction to verify.

Configure a complete HTTPS URL ending in `/_/public/payment/webhook?driver=paddle` as the notification destination and subscribe to transaction completion, subscription status changes, and refund adjustment events. The service verifies the raw request signature, persists the notification and processing job, and queries the provider's current state. It updates payment records and publishes business events after verifying transaction and subscription associations and amounts. Free trials do not create zero-amount charge records, and renewals are deduplicated by provider transaction ID. Periodic reconciliation rechecks unfinished checkouts, known refunds, and subscription transactions to recover missed notifications.

## Usage

Themes call `openCheckout` from `@platform/theme/payment/client.ts` to open a checkout owned by the current audience. The driver returns a client action; the browser loads Paddle.js with the public token and supplies Paddle with the return URL. A browser return is only a presentation signal: fulfillment should use payment status and business events.

Paddle may still use its default payment link in emails and other contexts. The configured checkout page must also load and initialize Paddle.js as described in the [Paddle documentation](https://developer.paddle.com/build/transactions/default-payment-link/).

## Notes

Unknown outcomes after creating a checkout, refund, or subscription cancellation are not automatically resubmitted, avoiding duplicate transactions. An unknown refund without a provider refund ID must be checked in Paddle and handled manually. Refunds may require approval; the local refund amount remains reserved while approval is pending.

## Entry Points

- `packages/service/app/payment.ts`: payment driver registration.
- `packages/service/common/payment/drivers/paddle-driver.ts`, `paddle-config.ts`: capabilities, configuration, and validation.
- `packages/service/common/payment/drivers/paddle.ts`: transaction, refund, and subscription operations.
- `packages/service/common/payment/drivers/paddle-notifications.ts`, `paddle-reconcile.ts`, `paddle-subscription.ts`: notification handling and reconciliation.
- `packages/platform/theme/payment/client.ts`: theme checkout entry point.
