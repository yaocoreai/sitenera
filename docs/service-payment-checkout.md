# Checkout and Payment Events

## Description

Business features own eligibility, amounts, orders, and entitlements, and create one-time or recurring checkouts through the payment capability. The payment context records checkout, charge, refund, and subscription facts and publishes changes to the business.

## How It Works

The business submits a payment subject, business reference, amount, description, and stable idempotency key. `payment.currency` selects the currency and overrides the caller's value; amounts are positive safe integers in the currency's smallest unit. Recurring checkouts may specify month or year and trial days. The intent and parameter snapshot are persisted before creation; a timeout is not a failure. Drivers supporting idempotent replay recover within the safe window using the original parameters and key; changing driver configuration or its window cannot extend the saved deadline.

Drivers declare replay safety separately for checkout, refund, and cancellation; undeclared safety is treated as unsafe. A non-replayable request is durably claimed before sending. An interruption or lost response leaves an unknown outcome that requires provider verification and cannot be automatically resent. Interruption after the intent is stored but before claim can be safely recovered. Subscription cancellation still queries provider status and can confirm an already effective cancellation.

The public site has no general price submission or purchase endpoint. A business should check eligibility and order state before calling the payment capability on the server. Themes can use `listPaymentMethods`, `openCheckout`, and `readCheckout` to list methods and open or read checkouts belonging to the current member or guest. Only the owning subject can obtain an open checkout's URL or client parameters. Browser return and checkout completion do not prove a successful charge.

Payment state changes and pending publication jobs are committed in one database batch. After signature verification and persistence of a provider webhook, processing attempts to verify provider facts, update state, and run business subscribers synchronously before acknowledging the notification; durable jobs recover incomplete work. After the first failed business delivery, queue processing retries at most three times; exceptions can be inspected and manually retried in Admin. Subscribers must be idempotent: interruption can cause an executed but unacknowledged handler to run again. No business deliveries are produced without registered subscribers.

Businesses obtain subscription definitions through `getPaymentChargeSucceededEvent()`, `getPaymentChargeFailedEvent()`, `getPaymentRefundUpdatedEvent()`, and `getPaymentSubscriptionUpdatedEvent()`. Events can repeat or arrive out of order; consumers should process by object ID and actual state version idempotently and query current facts with `getCharge`, `getRefund`, and `getSubscription`.

## Example

After checking eligibility and creating its own business record, server code can call:

```ts
const payment = await app.payment();
const checkout = await payment.createCheckout({
  driver: "stripe",
  subject: { kind: "member", id: memberId },
  reference: { kind: "membership", id: membershipId },
  purchase: { kind: "recurring", amount: { amount: 1200, currency: "USD" }, description: "Monthly membership", interval: "month", trialDays: 14 },
  idempotencyKey: operationId,
  returnUrl: "https://example.com/payment/success",
  cancelUrl: "https://example.com/payment/cancel",
});
```

Return URL origins must be allowed. Reuse the original parameters and idempotency key when recovering the same operation, and retain the business-record association.

## Entry Points

- `packages/service/app/payment.ts`: payment driver registration.
- `packages/service/common/payment/checkout.ts`, `refund.ts`, `subscription.ts`: checkout, refund, and subscription operations.
- `packages/service/common/payment/events.ts`: business events.
- `packages/platform/theme/payment/client.ts`: theme payment status and checkout client.
