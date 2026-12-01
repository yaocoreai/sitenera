# Creem Payments

## Description

The Creem driver supports one-time USD and EUR payments, monthly or yearly subscriptions, free trials, and business-initiated full refunds. Each price must be at least one whole currency unit. The refund API returns the transaction's entire remaining refundable amount and does not support partial refunds. The business decides eligibility; payment Admin only queries refunds.

## How It Works

Select test or live mode in payment settings and configure the store ID, webhook ID, API key, webhook signing secret, and product tax category for the same environment. The connection test reads the configured webhook and checks its store and environment. Creem is the merchant of record; product prices are created tax-inclusive, and the tax category must match the business.

Configure a complete HTTPS URL ending in `/_/public/payment/webhook?driver=creem` in Creem, subscribing to checkout, subscription-status, and `refund.created` events. Service verifies the raw-body signature, persists the notification and job, then queries checkout, product, transaction, or subscription facts. Only verified results update payment state and publish business events. Free trials do not create zero-amount charges; renewals are deduplicated by transaction ID. Successful notifications return HTTP 200.

Each payment intent creates a corresponding Creem product and checkout. Unknown outcomes after sending checkout, refund, or cancellation requests are not automatically resubmitted. Periodic jobs reconcile known checkouts and subscriptions and page through subscription transactions by product. If both checkout response and notification are lost, check Creem manually. A refund can return pending without an ID; the system keeps the amount reserved while waiting for notification or transaction reconciliation and links the ID when it arrives.

## Notes

Before enabling, validate one-time payments, trials, renewals, cancellations, refunds, and notification recovery in the corresponding merchant environment. See the [Creem API specification](https://github.com/armitage-labs/creem/blob/main/packages/sdk/openapi.json) for provider constraints.

## Entry Points

- `packages/service/app/payment.ts`: driver registration.
- `packages/service/common/payment/drivers/creem-driver.ts`, `creem-config.ts`: capabilities and configuration validation.
- `packages/service/common/payment/drivers/creem.ts`: products, checkout, and refunds.
- `packages/service/common/payment/drivers/creem-notifications.ts`, `creem-subscription.ts`: notification and subscription reconciliation.
