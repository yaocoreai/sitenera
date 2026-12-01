# Stripe Notifications and Reconciliation

## Description

The Stripe driver provides hosted Checkout, one-time payments, subscriptions, refunds, notifications, and reconciliation. Unknown outcomes are recovered using idempotent replay within the safe window and provider queries. See [Checkout and Payment Events](service-payment-checkout.md) for business checkout.

## How It Works

Stripe settings are private; Admin configuration reads do not return API or webhook secrets. The server accepts environment-matched restricted `rk_` or secret `sk_` keys, and the account and mode must match Stripe. The webhook URL ends in `/_/public/payment/webhook?driver=stripe`. New Checkout sessions specify the currency and disable Adaptive Pricing; requests being recovered retain their original saved parameters.

The endpoint should subscribe to:

- `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`;
- `charge.succeeded`, `charge.failed`;
- `refund.created`, `refund.updated`, `refund.failed`;
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`;
- `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`, `invoice_payment.paid`.

Provider object queries use Stripe API `2025-03-31.basil`. Unrecognized notifications are marked `needs_reconciliation` and do not publish payment success; subscribing to all Stripe events increases such records. See [Stripe event types](https://docs.stripe.com/api/events/types).

A one-time charge requires verification of the direct Checkout Session–PaymentIntent association. If a notification arrives before checkout creation returns, Service queries a unique session by PaymentIntent and checks local reference, amount, and currency; missing or ambiguous matches remain retryable. A verified successful charge can complete a one-time checkout in creating, open, unknown, or expired state; a failed charge does not change checkout completion. The first subscription record also requires the session to directly reference the subscription, and each checkout can have only one subscription. Checkout ends once the subscription leaves pending payment.

Later subscription invoices may differ from the initial checkout amount. After verifying invoice, payment, PaymentIntent, actual charge, subscription, account, and environment, Service records the actual amount for that occurrence; currency must still match the original checkout. Renewal failure publishes a charge-failed event only when a failed charge can be verified. Unmatched associations or amounts remain reconciliation errors. This does not imply subscription automatic tax is enabled.

## Recovery and Limits

External request timeouts are marked unknown. Within the safe window, checkout and refund recovery reuse the original request and idempotency key; pending refunds with a provider ID query current status. Long-unconfirmed created checkouts are queried in Stripe, subscription invoice history is scanned by paginated cursor, and cancellation queries provider status before recovery with the original key.

After the protection window, a refund without a provider ID is searched by original charge across pages and checked against local refund ID, amount, and currency; a checkout without a provider ID is searched across pages and checked against the local reference. Missing, ambiguous, or inconsistent matches remain unknown and require manual verification rather than being treated as success or failure.

When a refund already has a successful or failed local terminal state and the provider disagrees, the notification remains `retry` with a conflict reason; cumulative refunds are not automatically rewritten, and there is no automatic terminal-state correction. Refund notifications must match a local refund, charge, amount, and currency. Refunds started directly in Stripe without a local association do not automatically update local records. Disputes and fraud warnings have no dedicated business handling. Notification errors retain only safe diagnostics, not raw provider errors.

Payment Admin displays provider, account, environment, and available object IDs. Operation lists show provider idempotency keys and safe retry deadlines. Before enabling, validate payments, refunds, trials, renewals, cancellation, and recovery in the appropriate merchant environment.

## Entry Points

- `packages/service/common/payment/drivers/stripe.ts`, `stripe-webhook.ts`: Stripe requests and notification parsing.
- `packages/service/common/payment/webhook.ts`, `reconciliation.ts`: notification handling and reconciliation.
- `packages/service/common/payment/drivers/stripe-driver.ts`: driver capabilities and configuration.
