# PayPal Payments

## Description

The PayPal driver supports one-time charges, monthly or yearly subscriptions, free trials up to 365 days, immediate subscription cancellation, and business-initiated full or partial refunds. The business determines refund eligibility; payment Admin only queries refunds.

## How It Works

Select test or live mode in payment settings and configure the REST client ID, client secret, receiving merchant ID, and webhook ID. Credentials are stored in private configuration. Provider results are checked for receiving merchant, order reference, currency, and amount.

Configure a complete HTTPS URL ending in `/_/public/payment/webhook?driver=paypal` in the corresponding PayPal application. One-time payments require at least `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`, and `PAYMENT.CAPTURE.DENIED`. Service verifies notifications through PayPal's signature API, persists the notification and job, and queries the order; it captures only after approval. After checking capture status, amount, and merchant, it updates the checkout and publishes business events. Duplicate notifications do not duplicate charge events.

Subscriptions also require `BILLING.SUBSCRIPTION.CREATED`, `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.UPDATED`, `BILLING.SUBSCRIPTION.EXPIRED`, `BILLING.SUBSCRIPTION.CANCELLED`, `BILLING.SUBSCRIPTION.SUSPENDED`, and `PAYMENT.SALE.COMPLETED`. Service verifies subscriptions and plans and associates each renewal Sale with the local checkout. Free trials do not create charge records.

Periodic reconciliation scans subscription transactions by time range, narrowing incomplete responses. A failed transaction does not stop other transactions: the earliest failing range is recorded and retried after scanning to the present. Incomplete responses retain the cursor. One-time charges and renewals use Capture and Sale refund APIs respectively.

Order creation and capture use different stable idempotency keys. Automatic replay is limited to five hours after the initial operation; an outcome still unknown after that requires checking PayPal transactions rather than automatically capturing again. Scheduled jobs also query unfinished checkouts and pending refunds to recover missed notifications.

## Notes

The Admin connection test only confirms that client credentials obtain a token; the receiving merchant is verified during transaction reconciliation. Before enabling, validate checkout, subscriptions, trials, renewals, notifications, partial refunds, and failure recovery in the corresponding merchant environment.

## Entry Points

- `packages/service/app/payment.ts`: driver registration.
- `packages/service/common/payment/drivers/paypal-driver.ts`, `paypal-config.ts`: capabilities and configuration validation.
- `packages/service/common/payment/drivers/paypal.ts`: payment and refund driver.
- `packages/service/common/payment/drivers/paypal-notifications.ts`, `paypal-reconcile.ts`: notifications and order reconciliation.
- `packages/service/common/payment/drivers/paypal-subscriptions.ts`, `paypal-subscription-reconcile.ts`: subscription and renewal reconciliation.
