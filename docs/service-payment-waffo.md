# Waffo Pancake Payments

## Description

The Waffo Pancake driver supports one-time payments, monthly or yearly subscriptions, free trials, end-of-period cancellation, and partial or full refund requests initiated by the business. Refunds use Waffo refund tickets; ticket approval does not mean funds have been returned. The business decides refund eligibility, and the payment admin provides refund queries.

## How It Works

Configure the merchant ID, store ID, tax category, and RSA private key for the same merchant and environment in payment settings. The private key stays on the server. The connection test checks whether the credentials can access the merchant and store; it does not replace an actual transaction in that environment.

Configure raw HTTP notifications in Waffo using a complete URL ending in `/_/public/payment/webhook?driver=waffo`, and subscribe to one-time payment, subscription status, renewal, and refund events. The service uses the official SDK to verify the raw request signature, checks the store and environment, persists the notification with a processing job, and deduplicates by event type and business event ID. Notifications retain only identifiers and amounts needed for reconciliation. Payment records and business events are updated only after verifying the order, product, and actual charge or refund.

The driver creates a Waffo product and checkout session for a payment intent. Themes call `openCheckout` from `@platform/theme/payment/client.ts` to open a checkout owned by the current audience; a short-lived customer token is generated on opening and is not stored on the checkout. Free trials do not create zero-amount charge records. Periodic tasks recheck unfinished checkouts, subscription payments, and refund requests; recording a charge still requires signed evidence of the amount charged.

## Notes

Product descriptions are limited to 64 characters, and free trials to 1–365 days. Waffo treats product prices as tax-exclusive; the payment module requires the amount charged to match the business intent and leaves mismatches for reconciliation. Verify the buyer's total and the amount reported by the payment channel in the merchant sandbox.

When a payment channel does not report the charged amount, Waffo may fall back to the order price in GraphQL while omitting `chargedAmount` from the notification. The system records a charge only after receiving a signed notification with the matching charged amount; periodic queries alone are insufficient evidence. Notifications missing the amount are marked `needs_reconciliation`, and the payment overview shows payment and checkout identifiers; a one-time checkout also shows a reconciliation error. Reconciliation can continue if the notification arrives later. If the channel never reports the amount, reconcile manually against channel statements; the admin cannot directly confirm and backfill a charge. See [Waffo's payment amount documentation](https://docs.waffo.ai/api-reference/webhooks#payment-amount-in-graphql).

Subscription status describes the provider's current state, while charge records describe verified funds. A pending subscription can still open the original checkout; checkout ends when the subscription enters trial, active, or another non-pending state. Do not infer that a period has been paid from `active` alone; check that period's charge record.

Product, checkout, refund request, and cancellation operations use provider idempotency keys, with an automatic retry window of at most 23 hours. Refund requests use the merchant RSA signature, not a customer session token. Failed, returned, or rejected tickets may be resubmitted in Waffo, so the local refund amount remains reserved; a successful ticket still requires verification of the actual refund record and amount. Subscriptions support end-of-period cancellation only. Unverifiable amounts, associations, or statuses cause reconciliation to fail and retain the record.

Refund reconciliation checks the ticket, original payment, and business reference; refund notifications must also match a refund record. Waffo does not guarantee unique business references, so multiple tickets or a refund query reaching its per-request limit leave the result pending reconciliation rather than confirming from incomplete results. See [Waffo's refund API](https://docs.waffo.ai/api-reference/endpoints/refunds/overview) for ticket statuses.

Waffo supports partial refunds, but another refund ticket cannot be created for a payment with a successful refund or a ticket in progress. The payment module atomically checks existing refunds and reserved amounts; the business should decide the refund amount beforehand. If Waffo has a refund unknown locally, the provider may still reject the request and the Waffo dashboard must be checked. See [Create a Refund Ticket](https://docs.waffo.ai/api-reference/endpoints/refunds/create-refund-ticket).

## Entry Points

- `packages/service/app/payment.ts`: payment driver registration.
- `packages/service/common/payment/drivers/waffo-driver.ts`, `waffo-config.ts`: capabilities, configuration, and validation.
- `packages/service/common/payment/drivers/waffo.ts`: product, checkout, refund request, and subscription operations.
- `packages/service/common/payment/drivers/waffo-notifications.ts`, `waffo-payment-evidence.ts`: notifications and charged-amount evidence.
- `packages/service/common/payment/drivers/waffo-refund.ts`, `waffo-subscription.ts`: refund and subscription reconciliation.
