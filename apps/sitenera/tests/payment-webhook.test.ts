import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { exerciseStripeChargeReconciliation } from "./integration/sql-site-stripe-charge.ts";

it("verifies and durably queues Stripe notifications, then reconciles the current charge", () => withPaymentFixture(exerciseStripeChargeReconciliation));
