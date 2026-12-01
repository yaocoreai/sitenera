# ZPAY Payments

## Description

The ZPAY driver integrates the 7-pay.cn checkout for one-time CNY charges and business-initiated full refunds. It does not support subscriptions, trials, or partial refunds. Payment Admin only queries refunds.

## How It Works

Payment settings include merchant ID, merchant secret, public-site origin, and the Alipay or WeChat channel. The driver uses live mode only and is disabled by default; the public API documentation does not describe a test environment. The site origin must be HTTPS without a path, query, or fragment. Payment return URLs cannot contain query parameters or fragments; the business should retain its own checkout association.

ZPAY sends GET notifications to `/_/public/payment/zpay-notify`. Service verifies the signature and local amount, persists the notification, then queries ZPAY and checks merchant, order, amount, channel, and successful status. The charge fact, checkout state, and pending event are committed in one database batch. Scheduled polling of unfinished checkouts compensates for missed notifications; duplicates do not republish charge events.

The business initiates refunds through the common payment capability. A successful ZPAY response provides no refund ID, and the system does not pass off the local ID as a provider ID. Refund requests cannot be safely replayed; unknown outcomes retain unknown status and the refund reservation and must be checked in ZPAY rather than automatically resubmitted.

## Notes

ZPAY order queries require the merchant secret in HTTPS query parameters; the application does not store provider request URLs in payment error records. Before enabling, configure the notification address in the merchant dashboard and validate payments, notifications, reconciliation, and refunds in the actual merchant environment.

## Entry Points

- `packages/service/app/payment.ts`: driver registration.
- `packages/service/common/payment/drivers/zpay-driver.ts`, `zpay-config.ts`: capabilities and configuration validation.
- `packages/service/common/payment/drivers/zpay.ts`: checkout, order query, and refund protocol.
- `packages/service/common/payment/drivers/zpay-webhook.ts`: notifications and order reconciliation.
