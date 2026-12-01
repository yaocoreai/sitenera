# Payment Service

The payment context records checkout, charge, refund, and subscription facts. Business features own products, purchase eligibility, orders, and entitlements. Checkout completion is not proof of a successful charge, and trials do not create charges by themselves.

## Feature Documentation

- [Checkout and Payment Events](service-payment-checkout.md): business checkout and event consumption.
- [Stripe](service-payment-stripe.md), [PayPal](service-payment-paypal.md), [Creem](service-payment-creem.md): payments, notifications, and reconciliation.
- [Paddle](service-payment-paddle.md), [Waffo Pancake](service-payment-waffo.md), [ZPAY](service-payment-zpay.md): payments, refunds, and recovery.

## Configuration and Business Boundaries

`packages/service/app/payment.ts` registers Stripe, PayPal, Creem, Paddle, Waffo Pancake, and ZPAY individually. Each driver declares configuration fields, supported transactions, and replay safety policies; Admin builds settings forms from the registrations. Credential responses indicate only whether a value is set; leaving a field blank retains it, and clearing requires an explicit action. Updates use version checks against concurrent overwrites. Payment driver configuration is managed through payment APIs, not the general configuration API.

`payment.currency` determines the shared payment currency and is stored as an uppercase ISO code. CMS site creation initializes it in the same transaction; payment runtime does not read CMS data. Checkout creation overrides the caller's currency with this setting and stores it in the snapshot and provider request; creation fails when unset. Recovery of existing payments uses the original snapshot currency; refunds, renewals, and notification checks use the original payment record's currency. Drivers reject unsupported currencies rather than converting or switching them.

The owning business checks refund eligibility and calls the payment capability; payment Admin only queries refund records. Periodic jobs recover checkout, refund, and cancellation operations according to each driver's replay safety declaration. Idempotently replayable operations reuse the original key within the saved deadline; unknown outcomes after a non-replayable request require checking provider facts.

## Operations and Statistics

Management lists support combined filters for status, provider account, environment, and local record ID; checkout and subscription lists also filter reconciliation errors. Filtering occurs before pagination. The payment overview defaults to all production history and can switch to test mode. Charges, refunds, retained amounts, and reservations are aggregated by currency. Retained amounts exclude neither fees nor taxes and are not a withdrawable balance. Trends count currently successful charges and refunds by UTC record creation date for the past 30 days, not the actual settlement date.

Admin displays amounts with two decimal places, converts using the original currency's minor-unit precision, and neither changes historical amounts nor converts exchange rates. Payment event publication and business notifications first attempt synchronously, followed by at most three asynchronous retries after failure; exceptions can be opened from the overview and retried manually. Provider webhook retries are independent of business-notification retries.

Every 15 minutes the payment schedule submits six persistent jobs covering webhook recovery, Stripe checkout status, refund status, subscription and invoice reconciliation, refund retries, and cancellation retries. Each branch submits once per scheduled instant. Consumers select and claim records using execution time. Refund status reconciliation reads refunds with an existing provider ID. Refund retries check the original deadline again immediately before sending and only read refund history after expiry. Immediate and period-end cancellations share a job that checks the current subscription state before retrying.

## Entry Points

- `packages/service/app/payment.ts`: driver registration.
- `packages/service/common/payment/route.ts`, `service.ts`: API and service composition.
- `packages/service/common/payment/statistics.ts`: statistics and trends.

Admin lists filter before pagination and support status, provider account, environment, and local record ID. Checkout and subscription lists also support reconciliation anomalies. The payment overview defaults to all production history and can switch to test data. Aggregates group by currency and mark out-of-range amounts unavailable without hiding other currencies or counts. Retained payments exclude fee and tax adjustments and do not represent a withdrawable balance. The 30-day trend groups currently successful payments and refunds by their UTC record creation date.
